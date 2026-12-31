# Contributing to VPS Smooth

Thank you for your interest in contributing to **VPS Smooth**!

## Development Setup

- Node.js >= 20
- Zero third-party runtime dependencies across all workspaces

```bash
npm ci
npm run build
npm run typecheck
npm test
npm run check:bundle
npm run test:release
```

## Coding & Safety Guidelines

- Keep `packages/core` and `packages/generator` 100% browser-portable (zero `node:*` imports).
- Never embed credentials, private keys, or destructive firewall flush commands (`iptables -F`) in generated scripts or tests.
- All generated server optimization scripts must be idempotent, preserve active SSH ports, back up modified files, and pair with a clean rollback script.
