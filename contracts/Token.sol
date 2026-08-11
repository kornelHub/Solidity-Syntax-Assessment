pragma solidity 0.7.0;

import "./IERC20.sol";
import "./IMintableToken.sol";
import "./IDividends.sol";
import "./SafeMath.sol";

/**
 * @title Token
 * @notice Mintable ERC-20 backed 1:1 by ETH, with pro-rata ETH dividends.
 *
 * @dev Holders are tracked in an enumerable set (`_holders` + 1-based `_holderIndex`)
 *      so `recordDividend` can loop over non-zero balances in O(n). Accrued dividends
 *      are stored separately in `_withdrawable` and are not cleared when tokens move.
 */
contract Token is IERC20, IMintableToken, IDividends {
  // ------------------------------------------ //
  // ----- BEGIN: DO NOT EDIT THIS SECTION ---- //
  // ------------------------------------------ //
  using SafeMath for uint256;
  uint256 public totalSupply;
  uint256 public decimals = 18;
  string public name = "Test token";
  string public symbol = "TEST";
  mapping (address => uint256) public balanceOf;
  // ------------------------------------------ //
  // ----- END: DO NOT EDIT THIS SECTION ------ //  
  // ------------------------------------------ //
  /// @dev owner => spender => remaining allowance.
  mapping (address => mapping (address => uint256)) private _allowances;

  /// @dev Addresses with a non-zero token balance. Order is not stable (swap-and-pop on remove).
  address[] private _holders;

  /// @dev 1-based index into `_holders`. Zero means the address is not a current holder.
  mapping (address => uint256) private _holderIndex;

  /// @dev Accrued ETH dividends not yet withdrawn. Survives transfers and burns of the token balance.
  mapping (address => uint256) private _withdrawable;

  /// @notice Emitted on every mint, burn, or transfer of tokens.
  /// @param from Sender; `address(0)` on mint.
  /// @param to Recipient; `address(0)` on burn.
  /// @param value Token amount moved.
  event Transfer(address indexed from, address indexed to, uint256 value);

  /// @notice Emitted when `owner` sets or updates an allowance for `spender`.
  /// @param owner Account granting the allowance.
  /// @param spender Account allowed to spend on behalf of `owner`.
  /// @param value New allowance amount.
  event Approval(address indexed owner, address indexed spender, uint256 value);

  /// @notice Emitted when a dividend is recorded for current holders.
  /// @param sender Address that funded the dividend (`msg.sender`).
  /// @param amount ETH amount recorded (`msg.value`).
  event DividendRecorded(address indexed sender, uint256 amount);

  /// @notice Emitted when a holder withdraws accrued dividends.
  /// @param sender Holder whose dividend balance was cleared.
  /// @param dest Destination that received the ETH.
  /// @param amount ETH withdrawn.
  event DividendWithdrawn(address indexed sender, address indexed dest, uint256 amount);

  // IERC20

  /**
   * @notice Remaining number of tokens that `spender` may spend on behalf of `owner`.
   * @param owner Account that granted the allowance.
   * @param spender Account allowed to call `transferFrom`.
   * @return Remaining allowance.
   */
  function allowance(address owner, address spender) external view override returns (uint256) {
    return _allowances[owner][spender];
  }

  /**
   * @notice Transfer `value` tokens from the caller to `to`.
   * @param to Recipient (must be non-zero).
   * @param value Amount to transfer.
   * @return Always `true` on success.
   */
  function transfer(address to, uint256 value) external override returns (bool) {
    _transfer(msg.sender, to, value);
    return true;
  }

  /**
   * @notice Set the caller's allowance for `spender` to `value`.
   * @param spender Account allowed to spend (must be non-zero).
   * @param value New allowance amount.
   * @return Always `true` on success.
   */
  function approve(address spender, uint256 value) external override returns (bool) {
    require(spender != address(0), "Token:Zero address");

    _allowances[msg.sender][spender] = value;
    emit Approval(msg.sender, spender, value);
    return true;
  }

  /**
   * @notice Transfer `value` tokens from `from` to `to` using the caller's allowance.
   * @dev Decrements the allowance unless it is `type(uint256).max` (infinite approval).
   * @param from Token owner.
   * @param to Recipient (must be non-zero).
   * @param value Amount to transfer.
   * @return Always `true` on success.
   */
  function transferFrom(address from, address to, uint256 value) external override returns (bool) {
    uint256 currentAllowance = _allowances[from][msg.sender];
    require(currentAllowance >= value, "Token:Insufficient allowance");

    if (currentAllowance != type(uint256).max) {
      _allowances[from][msg.sender] = currentAllowance.sub(value);
    }

    _transfer(from, to, value);
    return true;
  }

  // IMintableToken

  /**
   * @notice Deposit ETH and mint the same amount of tokens to the caller.
   * @dev Reverts if `msg.value` is zero. Minted tokens are backed 1:1 by contract ETH.
   */
  function mint() external payable override {
    require(msg.value > 0, "Token:Zero amount");
    _update(address(0), msg.sender, msg.value);
  }

  /**
   * @notice Burn the caller's entire token balance and send the matching ETH to `dest`.
   * @param dest Recipient of the ETH.
   */
  function burn(address payable dest) external override {
    uint256 balance = balanceOf[msg.sender];
    require(balance > 0, "Token:Insufficient balance");
    _burn(dest, balance);
  }

  /**
   * @notice Burn a portion of the caller's balance and send the matching ETH to `dest`.
   * @param dest Recipient of the ETH.
   * @param amountToBurn Token amount to burn (wei).
   */
  function burnPartially(address payable dest, uint256 amountToBurn) external {
    require(balanceOf[msg.sender] >= amountToBurn, "Token:Insufficient balance");
    _burn(dest, amountToBurn);
  }

  /**
   * @dev Burn `amountToBurn` from the caller, then send the same amount of ETH to `dest`.
   *      Balance/supply updates happen before the external call (checks-effects-interactions).
   */
  function _burn(address payable dest, uint256 amountToBurn) private {
    _update(msg.sender, address(0), amountToBurn);

    (bool success, ) = dest.call{value: amountToBurn}("");
    require(success, "Token:Native token transfer failed");
  }

  /**
   * @dev Transfer `value` between two non-zero accounts.
   */
  function _transfer(address from, address to, uint256 value) private {
    require(from != address(0), "Token:Zero address");
    require(to != address(0), "Token:Zero address");
    _update(from, to, value);
  }

  /**
   * @dev Single chokepoint for mint, burn, and transfer balance changes.
   *
   * - `from == address(0)`: mint (increase `totalSupply` and credit `to`).
   * - `to == address(0)`: burn (debit `from` and decrease `totalSupply`).
   * - otherwise: move `value` from `from` to `to`.
   *
   * Also maintains the holder set used by `recordDividend`:
   * remove `from` when its balance hits zero; add `to` when its balance becomes positive.
   */
  function _update(address from, address to, uint256 value) private {
    if (from == address(0)) {
      totalSupply = totalSupply.add(value);
    } else {
      balanceOf[from] = balanceOf[from].sub(value, "Token:Insufficient balance");
    }

    if (to == address(0)) {
      totalSupply = totalSupply.sub(value);
    } else {
      balanceOf[to] = balanceOf[to].add(value);
    }

    if (from != address(0) && balanceOf[from] == 0) {
      _removeHolder(from);
    }
    if (to != address(0) && balanceOf[to] > 0) {
      _addHolder(to);
    }

    emit Transfer(from, to, value);
  }

  /**
   * @dev Insert into the holder set.
   */
  function _addHolder(address account) private {
    if (_holderIndex[account] == 0) {
      _holders.push(account);
      _holderIndex[account] = _holders.length;
    }
  }

  /**
   * @dev Remove via swap-and-pop. Array order is not preserved.
   */
  function _removeHolder(address account) private {
    uint256 idx = _holderIndex[account];
    if (idx != 0) {
      uint256 lastIdx = _holders.length;
      address last = _holders[lastIdx - 1];

      _holders[idx - 1] = last;
      _holderIndex[last] = idx;

      _holders.pop();
      _holderIndex[account] = 0;
    }
  }

  // IDividends

  /**
   * @notice Number of addresses currently holding a non-zero token balance.
   */
  function getNumTokenHolders() external view override returns (uint256) {
    return _holders.length;
  }

  /**
   * @notice Holder at the given 1-based index, or `address(0)` if out of bounds.
   * @param index 1-based position in the holder list (index `0` is always invalid).
   */
  function getTokenHolder(uint256 index) external view override returns (address) {
    if (index == 0 || index > _holders.length) {
      return address(0);
    }
    return _holders[index - 1];
  }

  /**
   * @notice Assign `msg.value` as an ETH dividend to all current token holders.
   * @dev Each holder gets `msg.value * balanceOf[holder] / totalSupply`.
   *      Integer division may leave a remainder; the last holder in `_holders`
   *      receives that dust so the full `msg.value` is always assigned.
   *      Accruals live in `_withdrawable` and survive later transfers/burns.
   */
  function recordDividend() external payable override {
    require(msg.value > 0, "Token:Zero amount");

    uint256 supply = totalSupply;
    uint256 numHolders = _holders.length;

    uint256 distributed = 0;
    for (uint256 i = 0; i < numHolders; i++) {
      address holder = _holders[i];

      uint256 share;
      if (i + 1 == numHolders) {
        // Last holder absorbs any rounding dust so the full msg.value is assigned.
        share = msg.value.sub(distributed);
      } else {
        share = msg.value.mul(balanceOf[holder]).div(supply);
        distributed = distributed.add(share);
      }

      _withdrawable[holder] = _withdrawable[holder].add(share);
    }
    emit DividendRecorded(msg.sender, msg.value);
  }

  /**
   * @notice Accrued but not-yet-withdrawn dividend for `payee`.
   */
  function getWithdrawableDividend(address payee) external view override returns (uint256) {
    return _withdrawable[payee];
  }

  /**
   * @notice Withdraw the caller's accrued dividend ETH to `dest`.
   * @dev Clears `_withdrawable[msg.sender]` before the external call (CEI).
   */
  function withdrawDividend(address payable dest) external override {
    uint256 amount = _withdrawable[msg.sender];
    require(amount > 0, "Token:Nothing to withdraw");

    _withdrawable[msg.sender] = 0;

    (bool success, ) = dest.call{value: amount}("");
    require(success, "Token:Native token transfer failed");

    emit DividendWithdrawn(msg.sender, dest, amount);
  }
}