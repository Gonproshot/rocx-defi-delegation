# RocX DeFi delegation signing page

Static signing page for narrowly scoped ERC-7710 delegations on Base Sepolia testnet.

- Source: `src/sign.mjs` and `src/config.mjs`
- Bundle: `app.js` built with esbuild from the source files
- The page reads `delegator` and `delegate` from URL parameters.
- It never asks for a seed phrase or private key.
- Delegations are limited by target, method, calldata, value, expiry, and call count.
