# Changelog

## [8.3.3](https://github.com/jxsuite/jx/compare/protocol-v8.3.2...protocol-v8.3.3) (2027-01-02)


### Bug Fixes

* **studio:** keep components following their defaults and never hide content in them ([#1254](https://github.com/jxsuite/jx/issues/1254)) ([9db63c8](https://github.com/jxsuite/jx/commit/9db63c861e72dd295b3934d9aaafc0770e265334))
* **studio:** rewrite links to a page when it is renamed or moved ([#1264](https://github.com/jxsuite/jx/issues/1264)) ([6526fe6](https://github.com/jxsuite/jx/commit/6526fe691beba40a88e3406b9aeb77cfb56bd4ec))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 10.1.0
    * @jxsuite/site bumped to 5.2.0

## [8.3.2](https://github.com/jxsuite/jx/compare/protocol-v8.3.1...protocol-v8.3.2) (2027-01-02)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 10.0.0

## [8.3.1](https://github.com/jxsuite/jx/compare/protocol-v8.3.0...protocol-v8.3.1) (2027-01-01)


### Bug Fixes

* **desktop:** switch to remote-only branches with a tracking branch ([#1034](https://github.com/jxsuite/jx/issues/1034)) ([6871ffb](https://github.com/jxsuite/jx/commit/6871ffb7d24031d84267aa18b81d92fc63f14235))
* **studio:** block a database row that misses a required field ([#1119](https://github.com/jxsuite/jx/issues/1119)) ([530221c](https://github.com/jxsuite/jx/commit/530221cf0a7515f20dfc0eaab935f0953fe0a435))
* **studio:** Discard restores a renamed file under its old name ([#1064](https://github.com/jxsuite/jx/issues/1064)) ([364e773](https://github.com/jxsuite/jx/commit/364e773661f6d01b30efbc2660dc07f368703cb7))
* **studio:** draw checkboxes and date fields for sqlite columns in the data grid ([#1096](https://github.com/jxsuite/jx/issues/1096)) ([a940851](https://github.com/jxsuite/jx/commit/a9408515179212bc03e8d096cb4ca1d5dbc603cc))
* **studio:** handle #, ? and % in media file names ([#1078](https://github.com/jxsuite/jx/issues/1078)) ([e7fe304](https://github.com/jxsuite/jx/commit/e7fe30449cb12a3c613513f466cc66a75f66da3b))
* **studio:** sort a database grid without losing the project folder ([#1116](https://github.com/jxsuite/jx/issues/1116)) ([75f6211](https://github.com/jxsuite/jx/commit/75f6211e5f0149a256823e1e74c3e9a4c5b17022))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.4.0

## [8.3.0](https://github.com/jxsuite/jx/compare/protocol-v8.2.0...protocol-v8.3.0) (2026-12-30)


### Features

* **compiler:** add `jx storage optimize` and `jx storage prune` ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **compiler:** make an added image's sizes for its store at once ([b7d3975](https://github.com/jxsuite/jx/commit/b7d3975b520b39426d7b8876e357b0f558117ad8))
* **desktop:** list an external store and serve its files ([ad3b3ac](https://github.com/jxsuite/jx/commit/ad3b3acc6a58608758c7ce31f2952488bd8b3cb7))
* **desktop:** optimize and prune a store from the desktop app ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **desktop:** read, write, remove and rename the files of a store ([b7d3975](https://github.com/jxsuite/jx/commit/b7d3975b520b39426d7b8876e357b0f558117ad8))
* **protocol:** add the optional media store listing route ([ad3b3ac](https://github.com/jxsuite/jx/commit/ad3b3acc6a58608758c7ce31f2952488bd8b3cb7))
* **schema:** add the external store contract and the storage extension core ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **server:** list an external store and serve its files ([ad3b3ac](https://github.com/jxsuite/jx/commit/ad3b3acc6a58608758c7ce31f2952488bd8b3cb7))
* **server:** read, write, remove and rename the files of a store ([b7d3975](https://github.com/jxsuite/jx/commit/b7d3975b520b39426d7b8876e357b0f558117ad8))
* **server:** serve a store's optimize and prune requests ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **storage:** make and remove a store's optimized sizes on demand ([#1004](https://github.com/jxsuite/jx/issues/1004)) ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **studio:** add files to an external store and change them ([#998](https://github.com/jxsuite/jx/issues/998)) ([b7d3975](https://github.com/jxsuite/jx/commit/b7d3975b520b39426d7b8876e357b0f558117ad8))
* **studio:** browse an external store's media in the library and pickers ([#997](https://github.com/jxsuite/jx/issues/997)) ([ad3b3ac](https://github.com/jxsuite/jx/commit/ad3b3acc6a58608758c7ce31f2952488bd8b3cb7))
* **studio:** connect and test S3 stores in project settings ([#992](https://github.com/jxsuite/jx/issues/992)) ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **studio:** optimize a store's images and remove unused sizes in Settings ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))


### Bug Fixes

* **compiler:** fail the build when a remote content source cannot be read ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **compiler:** never evaluate a template found in content ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **protocol:** write a renamed store file's URL safe for a CSS url() ([b7d3975](https://github.com/jxsuite/jx/commit/b7d3975b520b39426d7b8876e357b0f558117ad8))
* **site:** write a page's title as text ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **studio:** arrow keys in an open select move its list and not the canvas ([ad3b3ac](https://github.com/jxsuite/jx/commit/ad3b3acc6a58608758c7ce31f2952488bd8b3cb7))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.3.0

## [8.2.0](https://github.com/jxsuite/jx/compare/protocol-v8.1.0...protocol-v8.2.0) (2026-12-22)


### Features

* **connector:** expand dynamic routes from a data table through the build's resolver ([#816](https://github.com/jxsuite/jx/issues/816)) ([224f2c1](https://github.com/jxsuite/jx/commit/224f2c1f683d302434bb675f70eae148d5830444))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.2.0

## [8.1.0](https://github.com/jxsuite/jx/compare/protocol-v8.0.0...protocol-v8.1.0) (2026-12-21)


### Features

* **commerce:** checkout priced from content, opened through a Stripe provider extension ([#958](https://github.com/jxsuite/jx/issues/958)) ([b36e210](https://github.com/jxsuite/jx/commit/b36e210c4bc8dfbb9386de447b2c67f4f4207b3f))
* declare a project's env, write it to wrangler.jsonc, set Cloudflare secrets from Studio ([#952](https://github.com/jxsuite/jx/issues/952)) ([d664335](https://github.com/jxsuite/jx/commit/d664335df0323f5c65425bb39c6e5bd75fe88bd5))
* **studio:** email is sent, bound and edited from Studio through two generic class hints ([#957](https://github.com/jxsuite/jx/issues/957)) ([4ea2a6c](https://github.com/jxsuite/jx/commit/4ea2a6c227c4fb8eebe128857b3df89e3ce5545e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.1.0

## [8.0.0](https://github.com/jxsuite/jx/compare/protocol-v7.3.0...protocol-v8.0.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* **runtime:** adopt ai-deslop 0.8 and name every shared string vocabulary once ([#942](https://github.com/jxsuite/jx/issues/942))

### Features

* **runtime:** adopt ai-deslop 0.8 and name every shared string vocabulary once ([#942](https://github.com/jxsuite/jx/issues/942)) ([6f377af](https://github.com/jxsuite/jx/commit/6f377aff65ae7803dc5e9ea77a946815b2a05ffe))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.0.0

## [7.3.0](https://github.com/jxsuite/jx/compare/protocol-v7.2.0...protocol-v7.3.0) (2026-12-15)


### Features

* **server:** serve each activated project's canvas and static files from its own origin ([#817](https://github.com/jxsuite/jx/issues/817)) ([8c0abf6](https://github.com/jxsuite/jx/commit/8c0abf6e17c210aa8062b27e9aac345049b917c7))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.5.0

## [7.2.0](https://github.com/jxsuite/jx/compare/protocol-v7.1.2...protocol-v7.2.0) (2026-12-11)


### Features

* **studio:** pull updates from the header and Publish, and merge diverged branches ([#928](https://github.com/jxsuite/jx/issues/928)) ([0a72d05](https://github.com/jxsuite/jx/commit/0a72d0567a3cb39f9bb7be68aa2701b13a28f560))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.4.1

## [7.1.2](https://github.com/jxsuite/jx/compare/protocol-v7.1.1...protocol-v7.1.2) (2026-12-10)


### Bug Fixes

* **content:** list only the page's language from a localized collection ([#906](https://github.com/jxsuite/jx/issues/906)) ([7861e55](https://github.com/jxsuite/jx/commit/7861e5560d09e71d9670e9994285fff3ebd4531f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.4.0

## [7.1.1](https://github.com/jxsuite/jx/compare/protocol-v7.1.0...protocol-v7.1.1) (2026-12-08)


### Bug Fixes

* **studio:** resolve classes and load plugin schemas on the cloud platform ([#897](https://github.com/jxsuite/jx/issues/897)) ([605849c](https://github.com/jxsuite/jx/commit/605849cc4bd1db13ac2c4bf6112e57ef7d6d4b0f))


### Performance Improvements

* faster first package edit in the cloud (starter lockfiles, warm-up, accurate progress label) ([#900](https://github.com/jxsuite/jx/issues/900)) ([7336ec9](https://github.com/jxsuite/jx/commit/7336ec99c2576e23cbfa795070489269be0dc6cd))

## [7.1.0](https://github.com/jxsuite/jx/compare/protocol-v7.0.0...protocol-v7.1.0) (2026-12-04)


### Features

* **desktop:** the backend formats and lints function bodies in its own process ([#774](https://github.com/jxsuite/jx/issues/774)) ([21da4b4](https://github.com/jxsuite/jx/commit/21da4b4a9957e5340c597bc60d108da437c91d11))
* **schema:** discover npm Custom Elements Manifest components through one shared scan ([#810](https://github.com/jxsuite/jx/issues/810)) ([e720cc4](https://github.com/jxsuite/jx/commit/e720cc48e4bfafcc529790c3bd407653d7b8ccea))
* **server:** list declared dependencies on every backend and contain package dirs ([#811](https://github.com/jxsuite/jx/issues/811)) ([bb63ad6](https://github.com/jxsuite/jx/commit/bb63ad6a711b2cb0a6256919c61d5c6f35a23f79))
* **studio:** describe a relative-path extension by the string project.json holds ([#798](https://github.com/jxsuite/jx/issues/798)) ([37f808e](https://github.com/jxsuite/jx/commit/37f808efd471343781667e578e4166d8eb36f28f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.3.0

## [7.0.0](https://github.com/jxsuite/jx/compare/protocol-v6.7.0...protocol-v7.0.0) (2026-11-23)


### ⚠ BREAKING CHANGES

* **studio,desktop:** retire the resync reasons; every reconnect is a subscribe with sinceRev ([#739](https://github.com/jxsuite/jx/issues/739))

### Features

* **studio,desktop:** retire the resync reasons; every reconnect is a subscribe with sinceRev ([#739](https://github.com/jxsuite/jx/issues/739)) ([8d87e68](https://github.com/jxsuite/jx/commit/8d87e68c9fc551d22763ff7aaa9ab18868771970))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.2.1

## [6.7.0](https://github.com/jxsuite/jx/compare/protocol-v6.6.1...protocol-v6.7.0) (2026-11-23)


### Features

* **desktop:** project-state host serves the desktop session ([#727](https://github.com/jxsuite/jx/issues/727)) ([fb12d93](https://github.com/jxsuite/jx/commit/fb12d9371e0a1245594480b9c1f185393b87a122))
* **protocol,studio:** the cloud binding of project state, and Studio's half of it ([#732](https://github.com/jxsuite/jx/issues/732)) ([7206f61](https://github.com/jxsuite/jx/commit/7206f614d16d9807952c4073c68064b226aa4d93))
* **protocol:** project-state frame codecs and conformance suite ([#724](https://github.com/jxsuite/jx/issues/724)) ([e05fff3](https://github.com/jxsuite/jx/commit/e05fff3f6c26bef609d3e27a949c8fe92b102c45))
* **server:** a rename is one operation that completes or rolls back ([#731](https://github.com/jxsuite/jx/issues/731)) ([5fb6a0a](https://github.com/jxsuite/jx/commit/5fb6a0a35b6e91fd98641c261e9084e78f25400f))
* **server:** project-state dependency graph ([#725](https://github.com/jxsuite/jx/issues/725)) ([04ae064](https://github.com/jxsuite/jx/commit/04ae0649ae1ad72d0712bd10d5d24d84a4a65ad3))
* **server:** the dev server serves project state and keys collab rooms by document ([#728](https://github.com/jxsuite/jx/issues/728)) ([bf16222](https://github.com/jxsuite/jx/commit/bf162221a5b26a169ab36a6fc378b9bd974c85df))
* **studio:** convert a whole project between .json and .jxn from Project settings ([#717](https://github.com/jxsuite/jx/issues/717)) ([8d25ea7](https://github.com/jxsuite/jx/commit/8d25ea780feca9cc8623c1741037de20b735035c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.2.0

## [6.6.1](https://github.com/jxsuite/jx/compare/protocol-v6.6.0...protocol-v6.6.1) (2026-11-17)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.1.0

## [6.6.0](https://github.com/jxsuite/jx/compare/protocol-v6.5.0...protocol-v6.6.0) (2026-11-15)


### Features

* **ai:** one stream normalizer for the gateway and the direct client ([99a9637](https://github.com/jxsuite/jx/commit/99a963743aeb7259bf7af00ac2f4411851d2c21d))


### Bug Fixes

* **studio:** show a failed model listing wherever the catalogue is offered ([1269cb8](https://github.com/jxsuite/jx/commit/1269cb8596ef842835d57f135ccfa4d53013e709))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 8.0.0

## [6.5.0](https://github.com/jxsuite/jx/compare/protocol-v6.4.2...protocol-v6.5.0) (2026-11-15)


### Features

* **ai:** one stream normalizer for the gateway and the direct client ([99a9637](https://github.com/jxsuite/jx/commit/99a963743aeb7259bf7af00ac2f4411851d2c21d))


### Bug Fixes

* **studio:** show a failed model listing wherever the catalogue is offered ([1269cb8](https://github.com/jxsuite/jx/commit/1269cb8596ef842835d57f135ccfa4d53013e709))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 7.0.0

## [6.4.2](https://github.com/jxsuite/jx/compare/protocol-v6.4.1...protocol-v6.4.2) (2026-11-14)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 6.0.2

## [6.4.1](https://github.com/jxsuite/jx/compare/protocol-v6.4.0...protocol-v6.4.1) (2026-11-13)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 6.0.1

## [6.4.0](https://github.com/jxsuite/jx/compare/protocol-v6.3.0...protocol-v6.4.0) (2026-11-12)


### Features

* Open in Browser runs a component or a layout on its own ([#644](https://github.com/jxsuite/jx/issues/644)) ([dd6e18d](https://github.com/jxsuite/jx/commit/dd6e18df227e1c78cd0f8e296051b201fd808854))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 6.0.0

## [6.3.0](https://github.com/jxsuite/jx/compare/protocol-v6.2.5...protocol-v6.3.0) (2026-11-11)


### Features

* edit function bodies as TypeScript and store them as written ([#593](https://github.com/jxsuite/jx/issues/593)) ([c95636f](https://github.com/jxsuite/jx/commit/c95636fa1d7792e5bafb0cde3d242c188b456688))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 5.6.0

## [6.2.5](https://github.com/jxsuite/jx/compare/protocol-v6.2.4...protocol-v6.2.5) (2026-11-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 5.5.0

## [6.2.4](https://github.com/jxsuite/jx/compare/protocol-v6.2.3...protocol-v6.2.4) (2026-11-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 5.4.0

## [6.2.3](https://github.com/jxsuite/jx/compare/protocol-v6.2.2...protocol-v6.2.3) (2026-11-07)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 5.3.0

## [6.2.2](https://github.com/jxsuite/jx/compare/protocol-v6.2.1...protocol-v6.2.2) (2026-11-06)


### Bug Fixes

* **desktop,server:** keep git paths and commits inside a nested project ([#540](https://github.com/jxsuite/jx/issues/540)) ([5a11efc](https://github.com/jxsuite/jx/commit/5a11efcf7772dc71a82a3c2974418a170dc9876e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 5.2.0

## [6.2.1](https://github.com/jxsuite/jx/compare/protocol-v6.2.0...protocol-v6.2.1) (2026-11-04)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 5.1.0

## [6.2.0](https://github.com/jxsuite/jx/compare/protocol-v6.1.0...protocol-v6.2.0) (2026-11-03)


### Features

* **ai:** support anthropic messages api ([#526](https://github.com/jxsuite/jx/issues/526)) ([d6eefc3](https://github.com/jxsuite/jx/commit/d6eefc364a7e2097f08336c54298f5d8d85fb3d6))

## [6.1.0](https://github.com/jxsuite/jx/compare/protocol-v6.0.0...protocol-v6.1.0) (2026-10-31)


### Features

* **studio:** publish to a new branch when a hosted branch moved under your edits ([#522](https://github.com/jxsuite/jx/issues/522)) ([8941481](https://github.com/jxsuite/jx/commit/894148177a3199db7a1dbd20c225a09a2250ea3f))

## [6.0.0](https://github.com/jxsuite/jx/compare/protocol-v5.0.0...protocol-v6.0.0) (2026-10-29)


### ⚠ BREAKING CHANGES

* extensions resolve from the project only, first-party ones included ([#510](https://github.com/jxsuite/jx/issues/510))

### Features

* **compiler:** the bundler backend follows the runtime, esbuild on Node and Bun.build on Bun ([92c85db](https://github.com/jxsuite/jx/commit/92c85db1d3617ba9915de38aa7eb5888ddc6fa6d))
* **desktop:** the backend runs on Electron's Node in a utility process, and the app no longer ships Bun ([92c85db](https://github.com/jxsuite/jx/commit/92c85db1d3617ba9915de38aa7eb5888ddc6fa6d))
* **schema:** a runtime-neutral which ([92c85db](https://github.com/jxsuite/jx/commit/92c85db1d3617ba9915de38aa7eb5888ddc6fa6d))
* **server:** package operations run on npm's Arborist and write package-lock.json, and a lockfile-only package service serves the cloud ([92c85db](https://github.com/jxsuite/jx/commit/92c85db1d3617ba9915de38aa7eb5888ddc6fa6d))
* **server:** serve, file responses and globbing run on Node as well as Bun ([92c85db](https://github.com/jxsuite/jx/commit/92c85db1d3617ba9915de38aa7eb5888ddc6fa6d))
* **studio:** the cloud editor adds, removes and updates packages through the package service ([92c85db](https://github.com/jxsuite/jx/commit/92c85db1d3617ba9915de38aa7eb5888ddc6fa6d))


### Bug Fixes

* extensions resolve from the project only, first-party ones included ([#510](https://github.com/jxsuite/jx/issues/510)) ([ac70362](https://github.com/jxsuite/jx/commit/ac703627bd5c9d6874cf511049be3425904c9527))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 5.0.0

## [5.0.0](https://github.com/jxsuite/jx/compare/protocol-v4.0.0...protocol-v5.0.0) (2026-10-27)


### ⚠ BREAKING CHANGES

* **studio:** drop the dev server's Open Project ([#501](https://github.com/jxsuite/jx/issues/501))

### Code Refactoring

* **studio:** drop the dev server's Open Project ([#501](https://github.com/jxsuite/jx/issues/501)) ([604b254](https://github.com/jxsuite/jx/commit/604b2540a667bf2ed5adbdadddf532b1e8dfaa9b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 4.1.0

## [4.0.0](https://github.com/jxsuite/jx/compare/protocol-v3.0.0...protocol-v4.0.0) (2026-10-21)


### ⚠ BREAKING CHANGES

* **desktop:** installed Electrobun builds cannot update into this app; reinstall once.

### Features

* **desktop:** replace Electrobun with Electron, packaged with electron-builder ([#465](https://github.com/jxsuite/jx/issues/465)) ([1cd8130](https://github.com/jxsuite/jx/commit/1cd813071e3487cb6640f7f0aa92ec9295b53a9c))

## [3.0.0](https://github.com/jxsuite/jx/compare/protocol-v2.6.1...protocol-v3.0.0) (2026-10-17)


### ⚠ BREAKING CHANGES

* **studio,runtime,compiler:** Whitespace-only text is no longer slotted, the first slot of a duplicated name takes the group, and built output now distributes slotted children by name instead of writing every child into every slot. Self-target reactive style declarations now read var(--jx-s0) and similar instead of a per-element --jx-r variable. Studio's Edit and Design views render bound values live instead of showing binding text for component props, attributes and styles.

### Bug Fixes

* **studio,runtime,compiler:** render real sites on the canvas, fast outline, named slots ([#464](https://github.com/jxsuite/jx/issues/464)) ([6757dff](https://github.com/jxsuite/jx/commit/6757dfff34f6b85f696813ec37a1a46df690f114))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 4.0.0

## [2.6.1](https://github.com/jxsuite/jx/compare/protocol-v2.6.0...protocol-v2.6.1) (2026-10-06)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 3.0.0

## [2.6.0](https://github.com/jxsuite/jx/compare/protocol-v2.5.0...protocol-v2.6.0) (2026-10-03)


### Features

* backend-directed access: action-required refusals, offered actions, platform account rows ([8b8f2df](https://github.com/jxsuite/jx/commit/8b8f2dfcde78178921188e3f68da8010a831bb03))
* offer a hosted platform's plan when it refuses with subscription-required ([f4c860d](https://github.com/jxsuite/jx/commit/f4c860dccf31f502afb1db64f83e92869cb2b675))
* replace the hosted-plan client with backend-directed access ([8add52b](https://github.com/jxsuite/jx/commit/8add52b18e4a5d728a0f3db220503939804f1727))
* **studio:** address repo-space media by content version, so unchanged images repaint from cache ([74c7fd5](https://github.com/jxsuite/jx/commit/74c7fd53c9abcde63963717571a460a74506e24c))
* **studio:** jittered reconnect, wake on network or focus, and resync what a dropped socket missed ([88eb919](https://github.com/jxsuite/jx/commit/88eb919810d7ab7fc1c8f479769e0f1fa6e2fe0c))

## [2.5.0](https://github.com/jxsuite/jx/compare/protocol-v2.4.0...protocol-v2.5.0) (2026-10-01)


### Features

* **studio:** coalesce the cloud adapter's file reads into one batch request ([a38389a](https://github.com/jxsuite/jx/commit/a38389aaec445c005c943ee212dc73bc12b8447d))
* **studio:** coalesce the cloud adapter's file reads into one batch request ([e0fa49e](https://github.com/jxsuite/jx/commit/e0fa49eef4effc10f7178918ba322f5ed8f9ead9))

## [2.4.0](https://github.com/jxsuite/jx/compare/protocol-v2.3.1...protocol-v2.4.0) (2026-09-29)


### Features

* **studio:** the PAL can answer a project file's raw bytes ([ac3ad07](https://github.com/jxsuite/jx/commit/ac3ad07f6d75936363c7318b7e265ae7974981cd))
* **studio:** the PAL can answer a project file's raw bytes ([378b704](https://github.com/jxsuite/jx/commit/378b7047b35ec1eccf50b0cea324c7682782d15e))


### Bug Fixes

* **desktop,studio:** 5.x desktop windows booted without their backend; fail loud and report Browse errors ([3f50ec9](https://github.com/jxsuite/jx/commit/3f50ec92d68ee010aedeb35955c1ff673362fac1))
* **desktop:** the launcher's handlers mock needs the member the launcher imports ([c2279e1](https://github.com/jxsuite/jx/commit/c2279e19befbaea7aad80f57c3c2706949e8b1b7))
* Jx harness phase 0 — gate the desktop AI proxy, fix stop and usage handling in the agent loop ([6269c5e](https://github.com/jxsuite/jx/commit/6269c5e5708fe4cdb1691c72d52bce7ac5542ddb))
* **studio,desktop:** Browse reports why it could not choose a folder ([2e1a1cc](https://github.com/jxsuite/jx/commit/2e1a1cc7aa2e03b125afeeef29ea7ae6609cd310))
* **studio:** offer the account picker when Cloudflare names no account ([1337bc9](https://github.com/jxsuite/jx/commit/1337bc94b07d90c3ce481d1462cee4db197766f7))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 2.3.0

## [2.3.1](https://github.com/jxsuite/jx/compare/protocol-v2.3.0...protocol-v2.3.1) (2026-09-18)


### Bug Fixes

* **ai:** parse Cloudflare's array-shaped error envelope for BYOK providers ([e8158b6](https://github.com/jxsuite/jx/commit/e8158b680ec5dbbb016de784010768ca360cdd8a))
* **ai:** parse Cloudflare's array-shaped error envelope for BYOK providers ([172f061](https://github.com/jxsuite/jx/commit/172f06194f500312b4b8792839aa999ec9bc67b0))

## [2.3.0](https://github.com/jxsuite/jx/compare/protocol-v2.2.0...protocol-v2.3.0) (2026-09-14)


### Features

* **studio,server,protocol:** one toggle installs an extension and enables it ([1fe5f67](https://github.com/jxsuite/jx/commit/1fe5f6731c00c9421e8dcd8d1ca100d2b06f740e))
* **studio,server,protocol:** one toggle installs an extension and enables it ([17b2627](https://github.com/jxsuite/jx/commit/17b26270db18e23f2f66f7bb15e67db64b2eac22))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 2.2.0

## [2.2.0](https://github.com/jxsuite/jx/compare/protocol-v2.1.0...protocol-v2.2.0) (2026-08-30)


### Features

* **studio:** a hosted backend can import a site into a repository ([7ee546f](https://github.com/jxsuite/jx/commit/7ee546f46bbcab7227c51ae740b722394f8af8fe))


### Bug Fixes

* **studio:** a lapsed Cloudflare grant no longer ends the connect flow before it starts ([3b0da9b](https://github.com/jxsuite/jx/commit/3b0da9bac30cf5b56cb86a871496df42a0a153aa))
* **studio:** a lapsed Cloudflare grant no longer ends the connect flow before it starts ([49fed18](https://github.com/jxsuite/jx/commit/49fed181a088cc91b4454a9fb8eaf1ef5f101e42))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 2.1.0

## [2.1.0](https://github.com/jxsuite/jx/compare/protocol-v2.0.0...protocol-v2.1.0) (2026-08-27)


### Features

* **import:** limit the breakpoints an import keeps, and strip the classes it cannot use ([1332da8](https://github.com/jxsuite/jx/commit/1332da854e6db822b56219cfa7ab3a8ffbb1b43b))
* **import:** make jx-import --verify able to fail ([b7f7634](https://github.com/jxsuite/jx/commit/b7f7634fa26cedb5b8ac28c9a2daf4feb3783ae2)), closes [#232](https://github.com/jxsuite/jx/issues/232)
* **import:** the site-import workflow, end to end ([f701f33](https://github.com/jxsuite/jx/commit/f701f33bc035a8e5ce331530ff9886d25236da64))
* Open in Browser previews the working tree through the runtime ([c30c245](https://github.com/jxsuite/jx/commit/c30c2453a0ce426b0111518617b6ed88d9b367e1))
* **server,studio:** the import stream says what the run found, and can check its own fidelity ([367f374](https://github.com/jxsuite/jx/commit/367f3740a42d90e0f769ad21097c555e25d88b4d))
* **studio:** a backend may satisfy Open in Browser by rendering, not only by building ([8b599cf](https://github.com/jxsuite/jx/commit/8b599cf56792b70f82efb8e47050abf638cbc05e))
* **studio:** Open in Browser previews the canvas, and Build Site keeps the compiler ([b834eef](https://github.com/jxsuite/jx/commit/b834eefd1107663832695e99335919ccec42e9a4))
* **studio:** set the import's fidelity minimum in the New Project dialog ([ce1c05d](https://github.com/jxsuite/jx/commit/ce1c05d09336f8eb8e767988a119b517e625f6fa))
* **studio:** the site import is an agent turn — model, brief, live status, and a pause to ask ([3afd38c](https://github.com/jxsuite/jx/commit/3afd38c254e368f95eccbe01ca6f1168fe279aac))


### Bug Fixes

* **screenshots:** stop the screenshot lane churning, and fix the three defects underneath it ([b0d5f57](https://github.com/jxsuite/jx/commit/b0d5f570db2d8aa839469ad846eced8cf3051067))
* **server,desktop:** answer a directory listing in stable path order ([32f1362](https://github.com/jxsuite/jx/commit/32f13628fcde9704167cada10f8be54f2f238f9d))
* **server,studio:** findReferences answers about every reference, and the rename keeps its promise ([ce3266f](https://github.com/jxsuite/jx/commit/ce3266f3966363ef602201a864047d3a7314c22f))
* **studio:** the Packages table shows each dependency's own npm latest ([fe75f46](https://github.com/jxsuite/jx/commit/fe75f46c08b31ffc8fee3bce51edbe98e10ec772))
* **studio:** the Packages table shows each dependency's own npm latest ([e6610a8](https://github.com/jxsuite/jx/commit/e6610a859613c40ff6f4cb2c20652dc267cb234f))
* **studio:** the Packages table shows each dependency's own npm latest ([30d997b](https://github.com/jxsuite/jx/commit/30d997b3d25cad7b00ab8c2fdc4413d728b7e124))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 2.0.0

## [2.0.0](https://github.com/jxsuite/jx/compare/protocol-v1.2.1...protocol-v2.0.0) (2026-08-26)


### ⚠ BREAKING CHANGES

* **studio,desktop:** StudioPlatform's `saveSettings` is replaced by `patchSettings`, which takes a set/remove patch and answers with the resulting store. It stays optional, so an adapter that implements neither degrades to cache-only rather than throwing.

### Features

* **protocol:** type what an upload answers, and what a backend will accept ([d7d64e9](https://github.com/jxsuite/jx/commit/d7d64e9784dfcfabda28e44826ed6509660add6f))
* **studio:** declare assetSpace, and resolve media in the canvas realm ([9be7db9](https://github.com/jxsuite/jx/commit/9be7db9151e520caf2f65826968956f25304710b))


### Bug Fixes

* **studio,desktop:** settings are patches, and a blank field never deletes ([7e73fa9](https://github.com/jxsuite/jx/commit/7e73fa9c6d45e53a30f82b08148f9a7547fd22bc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.9.0

## [1.2.1](https://github.com/jxsuite/jx/compare/protocol-v1.2.0...protocol-v1.2.1) (2026-08-25)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.8.1

## [1.2.0](https://github.com/jxsuite/jx/compare/protocol-v1.1.2...protocol-v1.2.0) (2026-08-23)


### Features

* **studio:** Cloudflare is the lead AI recommendation, and can be reconnected ([#174](https://github.com/jxsuite/jx/issues/174)) ([01015f4](https://github.com/jxsuite/jx/commit/01015f496f8e13d9b06076de701cd1feccaaf2be))

## [1.1.2](https://github.com/jxsuite/jx/compare/protocol-v1.1.1...protocol-v1.1.2) (2026-08-21)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.8.0

## [1.1.1](https://github.com/jxsuite/jx/compare/protocol-v1.1.0...protocol-v1.1.1) (2026-08-21)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.7.0

## [1.1.0](https://github.com/jxsuite/jx/compare/protocol-v1.0.0...protocol-v1.1.0) (2026-08-19)


### Features

* **collab:** negotiate the wire envelope on the handshake — jx.collab.v1 ([25c3cf3](https://github.com/jxsuite/jx/commit/25c3cf31feeb4087797e7d9f182cb4f7345c4fcb))
* **protocol:** one failure shape — RFC 9457 problem details ([e2598da](https://github.com/jxsuite/jx/commit/e2598dab57d672d3c0f805d1d5789ad955c9df2f))
* **studio,server,desktop:** P4 wave A — the app can say what happened ([c319576](https://github.com/jxsuite/jx/commit/c3195762c0dd76472355dd3ae0eb9ba6fc12c0d3))
* **studio:** the Named Shell — P0–P8, the full UX redesign ([c8c3452](https://github.com/jxsuite/jx/commit/c8c345213307f2383ed5c4251ca6b388c8489504))


### Bug Fixes

* **server:** give the previewed site its own origin, so Open in Browser is the real site ([fcbaa0b](https://github.com/jxsuite/jx/commit/fcbaa0bc7679727cc20caf50e86ac10cf6aca911))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.6.0

## [1.0.0](https://github.com/jxsuite/jx/compare/protocol-v0.6.1...protocol-v1.0.0) (2026-07-30)


### ⚠ BREAKING CHANGES

* **studio:** `StudioPlatform` implementations must declare `createDestination` and honor `createProject`'s `destination`. `POST /__studio/create-project` rejects a request without one, and returns an absolute `root` for projects created outside the server root.

### Features

* **studio:** require a user-chosen destination for new projects ([0046d68](https://github.com/jxsuite/jx/commit/0046d68c4268489fadef9c9f37f414889fd88f4f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.5.0

## [0.6.1](https://github.com/jxsuite/jx/compare/protocol-v0.6.0...protocol-v0.6.1) (2026-07-24)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.4.0

## [0.6.0](https://github.com/jxsuite/jx/compare/protocol-v0.5.1...protocol-v0.6.0) (2026-07-22)


### Features

* enforce truthful marketing claims and add the missing LICENSE ([6e235b5](https://github.com/jxsuite/jx/commit/6e235b562d8b494afa3e8509b6bb98e4c2e3d9c6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.3.0

## [0.5.1](https://github.com/jxsuite/jx/compare/protocol-v0.5.0...protocol-v0.5.1) (2026-07-18)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.2.0

## [0.5.0](https://github.com/jxsuite/jx/compare/protocol-v0.4.0...protocol-v0.5.0) (2026-07-17)


### Features

* **studio:** spreadsheet grid editor — CSV grid tabs with batch save ([b0bd0dc](https://github.com/jxsuite/jx/commit/b0bd0dccb72a9541c77b877154783f376cd540fa))


### Bug Fixes

* **studio,compiler,parser,protocol,auth:** keep the promises the docs audit surfaced ([86740a9](https://github.com/jxsuite/jx/commit/86740a9364079016dd411682bc67ac75bc39e89a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 1.1.0

## [0.4.0](https://github.com/jxsuite/jx/compare/protocol-v0.3.1...protocol-v0.4.0) (2026-07-13)

### Features

- **auth:** Better Auth extension — sessions, permissions, auth-gated data ([32c871e](https://github.com/jxsuite/jx/commit/32c871e9fe48fdeed62e030354cc05adbf6efd19))
- **markup:** shared markup-conversion core package; sever studio/import from parser ([41141a1](https://github.com/jxsuite/jx/commit/41141a15ba51aa6f58ba1dee78731f15893eaff8))
- **studio:** data console — connections, schema push, secrets, data grid ([de02861](https://github.com/jxsuite/jx/commit/de02861a03c94460f0d332ac909438decbd4fd9d))
- **studio:** descriptor-contributed settings + fetched project schemas ([b85afaf](https://github.com/jxsuite/jx/commit/b85afaf9f6d340e1d916ad399fc758df36ced2e1))

### Dependencies

- The following workspace dependencies were updated
  - dependencies
    - @jxsuite/schema bumped to 1.0.0

## [0.3.1](https://github.com/jxsuite/jx/compare/protocol-v0.3.0...protocol-v0.3.1) (2026-07-08)

### Bug Fixes

- **protocol:** clarify npm coordinates and dependency in README ([f7c75b9](https://github.com/jxsuite/jx/commit/f7c75b9c11c17fa61de8cd9f7603b15e72e7fa95))

## [0.3.0](https://github.com/jxsuite/jx/compare/protocol-v0.2.0...protocol-v0.3.0) (2026-07-08)

### Features

- **collab:** the wire — ws client/room core, devserver endpoint, adapter members ([dc53b5d](https://github.com/jxsuite/jx/commit/dc53b5dcf24069ca6bc30051e330c8ccdcda0fe6))

## [0.2.0](https://github.com/jxsuite/jx/compare/protocol-v0.1.0...protocol-v0.2.0) (2026-07-07)

### Features

- **protocol:** @jxsuite/protocol — the Studio Backend Protocol package ([1c836b2](https://github.com/jxsuite/jx/commit/1c836b257aeffc9aad142b66c3d806daddf44f6f))

### Dependencies

- The following workspace dependencies were updated
  - dependencies
    - @jxsuite/schema bumped to 0.35.0
