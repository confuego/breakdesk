## 0.3.0 (2026-12-30)

### 🚀 Features

- **gateway:** limit how many calls each agent makes a minute ([#128](https://github.com/confuego/breakdesk/pull/128))
- **gateway-data:** save a call before it's made, and settle it once ([#102](https://github.com/confuego/breakdesk/pull/102))
- **gateway:** refuse to start with a price over $100 per million tokens ([#92](https://github.com/confuego/breakdesk/pull/92))

## 0.2.0 (2026-12-16)

### 🚀 Features

- **gateway:** set the largest call in the budget file, for every model or for one ([#77](https://github.com/confuego/breakdesk/pull/77))
- **gateway:** price each model, and refuse calls the gateway can't price ([#69](https://github.com/confuego/breakdesk/pull/69))
- **gateway:** pass agents' calls to claude, with expiring agent tokens and a case on every call ([#45](https://github.com/confuego/breakdesk/pull/45))

### 💅 Refactors

- end every arktype check's name in schema ([#52](https://github.com/confuego/breakdesk/pull/52))

## 0.1.0 (2026-12-12)

### 🚀 Features

- **gateway:** start only with a budget file that makes sense ([#33](https://github.com/confuego/breakdesk/pull/33))