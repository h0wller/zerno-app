# Local protocol fixture only

See `../../docs/telegram-oidc-integration.md` for current staged integration and reproduction commands.
This package contains a local-only official OIDC provider dev fixture and Chromium tests (one protocol smoke; one internal guest lifecycle against disposable SQLite). It is not mounted by Zerno, does not contact Telegram or use real accounts/credentials, and must never be exposed publicly. The provider dev interaction and HTTP-only loopback exception are for the fixture only.
