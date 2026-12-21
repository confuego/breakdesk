## 0.1.0 (2026-12-21)

### 🚀 Features

- **migrations:** run each migration in its own transaction ([#113](https://github.com/confuego/breakdesk/pull/113))
- **gateway-data:** save what each claude call costs, and add up the day and month ([#88](https://github.com/confuego/breakdesk/pull/88))

### 💅 Refactors

- **oms-data:** generate its table types from the migrations with kysely-codegen ([#121](https://github.com/confuego/breakdesk/pull/121))

## 0.0.2 (2026-12-16)

### 💅 Refactors

- **oms-data:** move the code that runs migrations into a shared package ([#70](https://github.com/confuego/breakdesk/pull/70))