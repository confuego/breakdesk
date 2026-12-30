## 0.3.0 (2026-12-30)

### 🚀 Features

- **pr-feedback:** write the log to one file per day and delete files older than 14 days ([#125](https://github.com/confuego/breakdesk/pull/125))
- **pr-feedback:** delete the log files of merged and closed pull requests in cleanup ([#122](https://github.com/confuego/breakdesk/pull/122))
- **pr-feedback:** say which pull requests were merged or closed in watch and cleanup output ([#118](https://github.com/confuego/breakdesk/pull/118))
- **pr-feedback:** show each pull request's ci and review status in pr-watch ([#101](https://github.com/confuego/breakdesk/pull/101))
- **pr-feedback:** say in json what cleanup removed and what it kept ([#105](https://github.com/confuego/breakdesk/pull/105))
- **pr-feedback:** show in pr-watch whether it finds reviews live ([#93](https://github.com/confuego/breakdesk/pull/93))
- **pr-feedback:** check for reviews as soon as github sends an event ([#89](https://github.com/confuego/breakdesk/pull/89))
- **pr-feedback:** click the pr-watch row for details, and colour its background ([#81](https://github.com/confuego/breakdesk/pull/81))

### 🩹 Fixes

- **pr-feedback:** stop waiting for a new bot token after 30 seconds ([#103](https://github.com/confuego/breakdesk/pull/103))

### 💅 Refactors

- mark private class members with private instead of # ([#104](https://github.com/confuego/breakdesk/pull/104))

## 0.2.0 (2026-12-16)

### 🚀 Features

- **pr-feedback:** show a short pr-watch status above the prompt ([#79](https://github.com/confuego/breakdesk/pull/79))
- **pr-feedback:** bring a pull request up to date with its base branch ([#75](https://github.com/confuego/breakdesk/pull/75))
- **pr-feedback:** check the app's permissions during setup ([#72](https://github.com/confuego/breakdesk/pull/72))
- **pr-feedback:** show how to create a github app during setup ([#64](https://github.com/confuego/breakdesk/pull/64))
- **pr-feedback:** print why a watch failed as json, and show it in the plugin ([#63](https://github.com/confuego/breakdesk/pull/63))

### 🩹 Fixes

- **pr-feedback:** skip threads that look dealt with when a watch first reads a pr ([#67](https://github.com/confuego/breakdesk/pull/67))
- **pr-feedback:** keep watching past an hour by renewing the bot's token ([#66](https://github.com/confuego/breakdesk/pull/66))
- **pr-feedback:** refuse to start a second watcher for the same repo ([#61](https://github.com/confuego/breakdesk/pull/61))

### 💅 Refactors

- **pr-feedback:** move cleanup's git helpers into their own file ([#74](https://github.com/confuego/breakdesk/pull/74))
- **pr-feedback:** move cleanup's types into their own file, and limit files to 300 lines ([#58](https://github.com/confuego/breakdesk/pull/58))
- end every arktype check's name in schema ([#52](https://github.com/confuego/breakdesk/pull/52))

## 0.1.0 (2026-12-12)

### 🚀 Features

- **pr-feedback:** colour the step lines on a terminal, with an icon for each level ([#29](https://github.com/confuego/breakdesk/pull/29))
- **pr-feedback:** add a watch command that waits for new review feedback ([#28](https://github.com/confuego/breakdesk/pull/28))
- **pr-feedback:** log each step to stderr and to a log file ([#27](https://github.com/confuego/breakdesk/pull/27))
- **pr-feedback:** add a setup screen that connects a github app to a repo ([#23](https://github.com/confuego/breakdesk/pull/23))
- **pr-feedback:** clean up branches and worktrees of finished prs ([#22](https://github.com/confuego/breakdesk/pull/22))
- **pr-feedback:** list a pr's review feedback from people with write access ([#20](https://github.com/confuego/breakdesk/pull/20))
- **pr-feedback:** push and open prs as a configured github app bot ([#11](https://github.com/confuego/breakdesk/pull/11))

### 🩹 Fixes

- **pr-feedback:** clean up branches that are behind their pull request ([#25](https://github.com/confuego/breakdesk/pull/25))