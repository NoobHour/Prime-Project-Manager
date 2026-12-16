# Security

This application currently targets local, authenticated, single-process use. It is not a reviewed public Internet deployment.

Keep the host-facing port bound to loopback. The Docker container listens on its internal interface; the supplied Compose files publish only on 127.0.0.1. Keep normal application databases and session keys private.

The persistent local demo (`pnpm demo`) uses publicly documented credentials and preserves edits. Keep that mode local and use fictional data only. The separate portfolio sandbox (`compose.demo.yaml` or `pnpm demo:hosted`) is designed for a hosted preview: it creates temporary fictional data, resets periodically, and blocks account changes and new uploads. Shared visitor edits remain visible until reset; it is not a moderation system. Before publishing a sandbox URL, validate HTTPS, exact origin, proxy routing, traffic limits and resets on the actual server. See [PORTFOLIO-DEMO.md](docs/PORTFOLIO-DEMO.md). Neither demo mode is suitable for real customer data.

Do not post credentials, customer information or exploit details in a public issue. For [Prime-Project-Manager](https://github.com/NoobHour/Prime-Project-Manager), use GitHub's private vulnerability reporting if it is enabled, or arrange a private reporting channel with [NoobHour](https://github.com/NoobHour). No dedicated security email address is advertised. Fork maintainers should provide their own reporting contact.

Security-relevant changes should include regression coverage for authorization, input validation, CSRF, session revocation and migration preservation. Dependency updates must preserve the lockfile and pass the build/tests.

## Known dependency advisories

The December 16, 2026 lockfile audit is not clean. The production audit reports one advisory and the full audit, which adds development tools, reports 22 more.

### Quill (production)

Quill 2.0.3 has a low-severity HTML-export XSS advisory, [GHSA-v3m3-f69x-jf25](https://github.com/advisories/GHSA-v3m3-f69x-jf25), and no patched release. The affected export is in use: PrimeNG's editor calls `getSemanticHTML()` on every edit.

Rich text is untrusted. The API sanitizes it with a formatting-only allowlist before storing/returning it; Angular also sanitizes rendered HTML. Scripts, event attributes, styles, embedded media and unsafe link schemes are disallowed server-side. Regression tests exercise hostile HTML through this sanitizer. These controls mitigate the application's saved/rendered-content path; they do not constitute a fix of Quill itself. Do not render editor output as trusted HTML or bypass sanitization. Reassess this advisory before a hosted release and when updating the editor.

### tar (development tools only)

tar 7.5.24 has 22 advisories (21 high, one moderate), fixed only in tar 8.0.2 and later. It arrives through `@angular/cli` 21 by way of `pacote` and `node-gyp`, and is not in the production install.

Do not force tar 8 with an override. Its extraction API changed and `pacote` 21 then fails to unpack packages, although the build and tests still pass. The CLI uses `pacote` only to read registry metadata during `ng update`, which does not unpack archives, and `pnpm-workspace.yaml` does not allow dependency native builds that would run `node-gyp`. Do not use these copies of `pacote` or `node-gyp` on untrusted archives. Angular CLI 22 no longer depends on `pacote`, so a move to Angular 22 should remove this exception.

### Overrides

The overrides in `pnpm-workspace.yaml` patch other Angular build tools whose own ranges exclude the fixed releases. Remove each one when upstream ranges include the fix. Before adding another across a major version, run the tool that uses it: a passing build does not exercise every path.
