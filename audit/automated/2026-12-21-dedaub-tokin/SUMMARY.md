# Dedaub Tok{In} — automated token scan for Vestria (VRIA) (21 Dec 2026)

- Provider: Dedaub Tok{In} (bytecode-level ERC-20 token scanner: Gigahorse decompiler + DEX buy/sell simulation).
- Scope: **Vestria (VRIA) token** on BNB Smart Chain — `0x2AbE412185365e04BA3998C894Fc616Ee58E8b89` (token-level scan, not the Liquidity Vault contracts).
- Result: **27 of 27 checks passed**, 0 flags (0 danger, 0 warnings): funds can be drained, source available, proxy, mint, burn, self-destruct, cooldown, blacklist/whitelist, external call, timebomb, pause, owner privileges, tax (0%/0%), caps, transfer guards, fake balances, hidden selectors, approval relay, allowance bypass — all passed. Owner renounced; source available; 1 DEX pool (UniV3 VRIA/USDC `0xb4A73eaA187AEd27BeA4ac399b268618C3cB32C7`, ~$21K liquidity).
- Public report: https://tokin.dedaub.com/scan/binance/0x2abe412185365e04ba3998c894fc616ee58e8b89
- Live on https://vestrionis.io: badge in the security banner, facts pages `#security-reviews`.
