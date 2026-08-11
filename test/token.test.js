import { expect } from 'chai'
import { getBalance } from './utils/index.js'

const Token = artifacts.require("./Token")

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
const MAX_UINT = '115792089237316195423570985008687907853269984665640564039457584007913129639935'

const assertHolderList = async (token, ...addresses) => {
  const n = await token.getNumTokenHolders()
  const p = []
  for (let i = 1; i <= n; i += 1) {
    p.push(token.getTokenHolder(i))
  }
  const a = await Promise.all(p)
  const aSorted = a.map(add => add.toLowerCase()).sort()
  const inSorted = addresses.map(add => add.toLowerCase()).sort()
  expect(aSorted.length).to.eql(inSorted.length)
  expect(aSorted).to.eql(inSorted)
}

contract('Token', accounts => {
  let token

  beforeEach(async () => {
    token = await Token.new()
  })

  it('has default values', async () => {
    await token.name().should.eventually.eq('Test token')
    await token.symbol().should.eventually.eq('TEST')
    await token.decimals().should.eventually.eq('18')
    await token.totalSupply().should.eventually.eq('0')
  })

  it('can be minted', async () => {
    await token.mint().should.be.rejected

    await token.mint({ value: 23 })
    await token.balanceOf(accounts[0]).should.eventually.eq('23')
    await token.totalSupply().should.eventually.eq('23')

    await token.mint({ value: 50 })
    await token.balanceOf(accounts[0]).should.eventually.eq('73')
    await token.totalSupply().should.eventually.eq('73')

    await getBalance(token.address).should.eventually.eq('73')

    await token.mint({ value: 50, from: accounts[1] })
    await token.balanceOf(accounts[0]).should.eventually.eq('73')
    await token.balanceOf(accounts[1]).should.eventually.eq('50')
    await token.totalSupply().should.eventually.eq('123')

    await getBalance(token.address).should.eventually.eq('123')
  })

  it('can be burnt', async () => {
    await token.mint({ value: '23' })
    await token.mint({ value: '50', from: accounts[1] })

    await getBalance(token.address).should.eventually.eq('73')

    const preBal = await getBalance(accounts[9])

    await token.burn(accounts[9])
    await getBalance(token.address).should.eventually.eq('50')

    const postBal = await getBalance(accounts[9])

    expect(postBal.sub(preBal)).to.eq(23)
  })

  describe('once minted', () => {
    beforeEach(async () => {
      await token.mint({ value: 50 })
      await token.mint({ from: accounts[1], value: 50 })
    })

    it('can be transferred directly', async () => {
      await token.transfer(accounts[2], 1, { from: accounts[1] })
      await token.balanceOf(accounts[1]).should.eventually.eq('49')
      await token.balanceOf(accounts[2]).should.eventually.eq('1')
      await token.totalSupply().should.eventually.eq('100')

      await token.transfer(accounts[1], 2, { from: accounts[2] }).should.be.rejected
    })

    it('can be transferred indirectly', async () => {
      await token.approve(accounts[1], 5)
      await token.allowance(accounts[0], accounts[1]).should.eventually.eq(5)

      await token.approve(accounts[1], 10)
      await token.allowance(accounts[0], accounts[1]).should.eventually.eq(10)

      await token.transferFrom(accounts[0], accounts[2], 11, { from: accounts[1] }).should.be.rejected
      await token.transferFrom(accounts[0], accounts[2], 9, { from: accounts[1] })

      await token.balanceOf(accounts[0]).should.eventually.eq('41')
      await token.balanceOf(accounts[1]).should.eventually.eq('50')
      await token.balanceOf(accounts[2]).should.eventually.eq('9')

      await token.allowance(accounts[0], accounts[1]).should.eventually.eq(1)
      await token.transferFrom(accounts[0], accounts[1], 2, { from: accounts[1] }).should.be.rejected
      await token.transferFrom(accounts[0], accounts[1], 1, { from: accounts[1] })

      await token.balanceOf(accounts[0]).should.eventually.eq('40')
      await token.balanceOf(accounts[1]).should.eventually.eq('51')
      await token.balanceOf(accounts[2]).should.eventually.eq('9')

      await token.allowance(accounts[0], accounts[1]).should.eventually.eq(0)
    })

    describe('can record dividends', () => {
      it('and disallows empty dividend', async () => {
        await token.recordDividend().should.be.rejected
      })
      
      it('and keeps track of holders when minting and burning', async () => {
        await assertHolderList(token, accounts[0], accounts[1])

        await token.mint({ value: 100, from: accounts[2] })
        await token.burn(accounts[9])

        await token.balanceOf(accounts[0]).should.eventually.eq('0')
        await token.balanceOf(accounts[1]).should.eventually.eq('50')
        await token.balanceOf(accounts[2]).should.eventually.eq('100')

        await assertHolderList(token, accounts[1], accounts[2])

        await token.recordDividend({ from: accounts[5], value: 1500 })

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(0)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(500)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(1000)

        await assertHolderList(token, accounts[1], accounts[2])
      })

      it('and keeps track of holders when transferring', async () => {
        await token.transfer(accounts[2], 25)
        await token.transfer(accounts[3], 0)

        await token.approve(accounts[0], 50, { from: accounts[1] })
        await token.transferFrom(accounts[1], accounts[2], 50)

        await token.balanceOf(accounts[0]).should.eventually.eq('25')
        await token.balanceOf(accounts[1]).should.eventually.eq('0')
        await token.balanceOf(accounts[2]).should.eventually.eq('75')
        await token.balanceOf(accounts[3]).should.eventually.eq('0')

        await assertHolderList(token, accounts[0], accounts[2])

        await token.recordDividend({ from: accounts[5], value: 1000 })

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(0)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(750)
        await token.getWithdrawableDividend(accounts[3]).should.eventually.eq(0)
      })

      it('and compounds the payouts', async () => {
        await token.transfer(accounts[2], 25)

        await token.balanceOf(accounts[0]).should.eventually.eq('25')
        await token.balanceOf(accounts[1]).should.eventually.eq('50')
        await token.balanceOf(accounts[2]).should.eventually.eq('25')

        await token.recordDividend({ from: accounts[5], value: 1000 })

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(500)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250)

        // do some transfer to update the proportional holdings
        await token.transfer(accounts[2], 25, { from: accounts[1] })
        await token.mint({ value: 75, from: accounts[1] })
        await token.burn(accounts[0], { from: accounts[0] })

        await token.balanceOf(accounts[0]).should.eventually.eq('0')
        await token.balanceOf(accounts[1]).should.eventually.eq('100')
        await token.balanceOf(accounts[2]).should.eventually.eq('50')
        await token.totalSupply().should.eventually.eq('150')

        await assertHolderList(token, accounts[1], accounts[2])

        await token.recordDividend({ from: accounts[5], value: 90 })

        // check that new payouts are in accordance with new holding proportions
        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250 + 0)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(500 + 60)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250 + 30)
      })

      it('and allows for withdrawals in-between payouts', async () => {
        await token.transfer(accounts[2], 25)

        await token.balanceOf(accounts[0]).should.eventually.eq('25')
        await token.balanceOf(accounts[1]).should.eventually.eq('50')
        await token.balanceOf(accounts[2]).should.eventually.eq('25')

        await assertHolderList(token, accounts[0], accounts[1], accounts[2])

        await token.recordDividend({ from: accounts[5], value: 1000 })

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(500)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250)

        // check that withdrawal works!
        const preBal = await getBalance(accounts[9])
        await token.withdrawDividend(accounts[9], { from: accounts[1]} )
        const postBal = await getBalance(accounts[9])
        expect(postBal.sub(preBal)).to.eq(500)

        // check that withdrawable balance has been reset for account 1
        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(0)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250)
      })

      it('and allows for withdrawals even after holder relinquishes tokens', async () => {
        await token.transfer(accounts[2], 25)

        await token.balanceOf(accounts[0]).should.eventually.eq('25')
        await token.balanceOf(accounts[1]).should.eventually.eq('50')
        await token.balanceOf(accounts[2]).should.eventually.eq('25')

        await assertHolderList(token, accounts[0], accounts[1], accounts[2])

        await token.recordDividend({ from: accounts[5], value: 1000 })

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(500)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250)

        const preBal = await getBalance(accounts[9])

        // burn tokens
        await token.burn(accounts[9], { from: accounts[1] })

        await assertHolderList(token, accounts[0], accounts[2])

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(500)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250)

        // try withdrawing
        await token.withdrawDividend(accounts[9], { from: accounts[1] })

        // check dest balances
        const postBal = await getBalance(accounts[9])
        expect(postBal.sub(preBal)).to.eq(50 + 500)

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(0)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250)

        // record new dividend
        await token.recordDividend({ from: accounts[5], value: 80 })

        // this time accounts[1] doesn't get any payout because they no longer hold tokens
        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(250 + 40)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(0)
        await token.getWithdrawableDividend(accounts[2]).should.eventually.eq(250 + 40)
      })
    })
  })

  describe('additional scenarios', () => {
    it('cannot be burnt without a balance', async () => {
      await token.burn(accounts[9]).should.be.rejected
    })

    it('starts with no token holders', async () => {
      await token.getNumTokenHolders().should.eventually.eq('0')
    })

    it('returns the zero address for an out-of-bounds holder index', async () => {
      await token.mint({ value: 50 })

      await token.getTokenHolder(1).should.eventually.eq(accounts[0])
      // index is 1-based, so 0 is always out of bounds
      await token.getTokenHolder(0).should.eventually.eq(ZERO_ADDRESS)
      await token.getTokenHolder(2).should.eventually.eq(ZERO_ADDRESS)
    })

    it('re-adds a holder after they have been removed', async () => {
      await token.mint({ value: 50 })
      await assertHolderList(token, accounts[0])

      await token.burn(accounts[9])
      await assertHolderList(token)
      await token.getNumTokenHolders().should.eventually.eq('0')

      await token.mint({ value: 30 })
      await assertHolderList(token, accounts[0])
      await token.getNumTokenHolders().should.eventually.eq('1')
    })

    describe('once minted', () => {
      beforeEach(async () => {
        await token.mint({ value: 50 })
        await token.mint({ from: accounts[1], value: 50 })
      })

      it('rejects approvals to the zero address', async () => {
        await token.approve(ZERO_ADDRESS, 10).should.be.rejected
      })

      it('rejects transfers to the zero address', async () => {
        await token.transfer(ZERO_ADDRESS, 1).should.be.rejected
      })

      it('rejects transfers exceeding the balance', async () => {
        await token.transfer(accounts[2], 51).should.be.rejected
      })

      it('rejects transferFrom to the zero address', async () => {
        await token.approve(accounts[1], 10)
        await token.transferFrom(accounts[0], ZERO_ADDRESS, 5, { from: accounts[1] }).should.be.rejected
      })

      it('rejects transferFrom exceeding the allowance', async () => {
        await token.approve(accounts[1], 5)
        await token.transferFrom(accounts[0], accounts[2], 6, { from: accounts[1] }).should.be.rejected
      })

      it('does not decrement an infinite allowance', async () => {
        await token.approve(accounts[1], MAX_UINT)

        await token.transferFrom(accounts[0], accounts[2], 10, { from: accounts[1] })

        await token.balanceOf(accounts[2]).should.eventually.eq('10')
        await token.allowance(accounts[0], accounts[1]).should.eventually.eq(MAX_UINT)
      })

      it('removes a holder when their balance is transferred away entirely', async () => {
        await assertHolderList(token, accounts[0], accounts[1])

        await token.transfer(accounts[1], 50)

        await token.balanceOf(accounts[0]).should.eventually.eq('0')
        await token.balanceOf(accounts[1]).should.eventually.eq('100')
        await assertHolderList(token, accounts[1])
      })

      it('handles a self-transfer without corrupting the holder set', async () => {
        await token.transfer(accounts[0], 20)

        await token.balanceOf(accounts[0]).should.eventually.eq('50')
        await assertHolderList(token, accounts[0], accounts[1])
      })

      it('assigns rounding dust to the last holder', async () => {
        // 101 wei across two equal 50/50 holders => 50 each, and the last
        // holder (accounts[1], minted second) absorbs the leftover 1 wei
        await token.recordDividend({ from: accounts[5], value: 101 })

        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(50)
        await token.getWithdrawableDividend(accounts[1]).should.eventually.eq(51)

        // the full 101 wei dividend is now distributed, none left unassigned
        await getBalance(token.address).should.eventually.eq('201')
      })

      it('reverts when withdrawing with nothing accrued', async () => {
        await token.withdrawDividend(accounts[9], { from: accounts[3] }).should.be.rejected
      })

      it('reverts on a second withdrawal', async () => {
        await token.recordDividend({ from: accounts[5], value: 1000 })

        await token.withdrawDividend(accounts[9])
        await token.getWithdrawableDividend(accounts[0]).should.eventually.eq(0)

        await token.withdrawDividend(accounts[9]).should.be.rejected
      })
    })
  })
})