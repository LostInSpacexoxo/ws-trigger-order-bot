# WebSocket trigger order bot v0.1.0

## Goal

Ship a Node 20+ TypeScript ESM CLI and library for observing price, basis-point moves and cross-exchange spreads and executing carefully bounded orders through the ten specified public Siebly npm SDKs.

## Decisions

Use SDK-managed connections, authentication and order submission. Normalize prices, sizes and instrument increments to decimal strings. Round limit prices and quantities before checking limits. Recheck the target market on execution. Use an exclusively locked, synced JSONL intent log before sending writes. Treat uncertain submissions conservatively on replay. Live mode is explicit and credentials come only from the environment.

## Acceptance criteria

Watch, plan, run, status and cancel work through the installed CLI. Each supported venue exposes public market data, instrument metadata and guarded order operations. Live Hyperliquid writes display the builder-fee notice. Status reconstructs recorded activity and cancels are restricted to journal-owned open orders. Both published and git installation forms expose the CLI and typed exports.

## Test plan

Exercise trigger math and execution limits offline with deterministic ticks. Exercise the SDKs against local HTTP and WebSocket fixtures and inspect order attribution. Run CLI integration, locking, recovery, TypeScript, build and package installation checks. Provide a separate opt-in public connectivity test. Do not contact production exchanges during development.

## Implementation decisions

Use initial per-venue baselines and edge-triggered rearming. Compare directed spreads using the buy venue as denominator, with separate mid and executable BBO modes. Support USD, USDT and USDC quote units for capped orders. Persist trigger evidence with the intent and use separate dry and live budgets. Bind live acknowledgements to an account fingerprint. A missing acknowledgement reserves capacity until operator reconciliation.

Expose keyless market data and journal-scoped write functions at the package entry point. Use Coinbase Advanced Trade Global for linear perpetuals. Check contract quantities and multipliers through the published clients. Test all ten SDK order attributions and WebSocket subscriptions on loopback, verify perpetual instruments and exercise both execution modes through CLI subprocesses.
