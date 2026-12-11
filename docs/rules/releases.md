## Заголовки релизов

Заголовок GitHub-релиза — `vX.Y.Z: <главная фича>`. Фича берётся из тела
релиза: тела здесь дописываются руками и начинаются с `## Раскладки окон для
терминалов Claude` — этот заголовок и едет в название. Пока тело осталось
автогенерацией — release-please (`## [4.1.0](…) (дата)`) или git-cliff (`## v4.2.0 - дата`,
его собирает `release.yml`), либо сразу рубрика вроде `### Bug Fixes`, — фичи в нём нет, и названием остаётся просто `vX.Y.Z`.

- `scripts/release-title.js` — вся логика; чистые `versionFromTag()`,
  `featureFromBody()`, `releaseTitle()` покрыты `scripts/release-title.test.js`.
- Вручную: `node scripts/release-title.js [--all] [--dry-run] [tag...]`
  (без аргументов — последний релиз). Нужен залогиненный `gh`.
- В CI: шаг `Set release title` в `release.yml` сразу после выпуска (событий от
  GITHUB_TOKEN GitHub в workflow не пускает, поэтому именно шаг) и
  `release-title.yml` на `release: edited` — правка тела переименовывает релиз.

