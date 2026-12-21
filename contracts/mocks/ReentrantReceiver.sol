// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IVestriaLiquidityVault {
    function depositNative(uint32 termId) external payable returns (uint256 tokenId);

    function redeem(uint256 tokenId) external;
}

/// @notice Test-only holder that attempts to re-enter redeem() when receiving BNB.
contract ReentrantReceiver {
    IVestriaLiquidityVault public immutable vault;
    uint256 public tokenId;
    bool public reentrySucceeded;
    uint256 public received;

    constructor(IVestriaLiquidityVault vault_) {
        vault = vault_;
    }

    function open(uint32 termId) external payable returns (uint256) {
        tokenId = vault.depositNative{value: msg.value}(termId);
        return tokenId;
    }

    function attackRedeem() external {
        vault.redeem(tokenId);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    receive() external payable {
        received += msg.value;
        if (msg.sender == address(vault) && !reentrySucceeded) {
            try vault.redeem(tokenId) {
                reentrySucceeded = true;
            } catch {
                // Reentrancy guard is expected to reject the nested call.
            }
        }
    }
}
