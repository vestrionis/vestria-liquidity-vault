# GoPlus Security — automated token risk scan for Vestria (VRIA) (21 Dec 2026)

- Provider: GoPlus Security Token Security API (automated, free public API).
- Scope: Vestria (VRIA) ERC-20 token on BNB Smart Chain — 0x2AbE412185365e04BA3998C894Fc616Ee58E8b89 (token-level risk scan, not the Liquidity Vault contracts).
- Result: no honeypot (is_honeypot=0), buy/sell/transfer tax 0%, open source, not mintable, no proxy, no blacklist/whitelist, not pausable, hidden owner = no, external call = no, cannot take back ownership = no, no self-destruct, no owner-change-balance, anti-whale/cooldown/slippage flags = no.
- Public API result: https://api.gopluslabs.io/api/v1/token_security/56?contract_addresses=0x2abe412185365e04ba3998c894fc616ee58e8b89
- Published on https://vestrionis.io: badge in the security banner, facts pages `#security-reviews`.
