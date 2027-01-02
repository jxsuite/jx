# Changelog

## [1.0.3](https://github.com/jxsuite/jx/compare/storage-s3-v1.0.2...storage-s3-v1.0.3) (2027-01-02)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 10.1.0
    * @jxsuite/storage bumped to 1.0.3
  * devDependencies
    * @jxsuite/compiler bumped to 14.0.0
    * @jxsuite/parser bumped to 7.0.2

## [1.0.2](https://github.com/jxsuite/jx/compare/storage-s3-v1.0.1...storage-s3-v1.0.2) (2027-01-02)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 10.0.0
    * @jxsuite/storage bumped to 1.0.2
  * devDependencies
    * @jxsuite/compiler bumped to 13.0.0
    * @jxsuite/parser bumped to 7.0.1

## [1.0.1](https://github.com/jxsuite/jx/compare/storage-s3-v1.0.0...storage-s3-v1.0.1) (2027-01-01)


### Bug Fixes

* **desktop:** switch to remote-only branches with a tracking branch ([#1034](https://github.com/jxsuite/jx/issues/1034)) ([6871ffb](https://github.com/jxsuite/jx/commit/6871ffb7d24031d84267aa18b81d92fc63f14235))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.4.0
    * @jxsuite/storage bumped to 1.0.1
  * devDependencies
    * @jxsuite/compiler bumped to 12.4.0
    * @jxsuite/parser bumped to 7.0.0

## 1.0.0 (2026-12-30)


### Features

* **compiler:** add `jx storage optimize` and `jx storage prune` ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **compiler:** build a site's media from an external store ([#994](https://github.com/jxsuite/jx/issues/994)) ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **desktop:** optimize and prune a store from the desktop app ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **parser:** load content collections from an external store ([#995](https://github.com/jxsuite/jx/issues/995)) ([0f78004](https://github.com/jxsuite/jx/commit/0f7800462e784c764843468e97ccca57cbd4806d))
* **schema:** add the external store contract and the storage extension core ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **schema:** describe stored sizes and store delivery ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **server:** serve a store's optimize and prune requests ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **site:** read a file's metadata without the whole file ([e696760](https://github.com/jxsuite/jx/commit/e69676016d7e1030b5c0aa75c99d499b7ace2822))
* **storage-s3:** publish the S3 storage provider ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **storage:** apply a store image's own focal point ([#1018](https://github.com/jxsuite/jx/issues/1018)) ([e696760](https://github.com/jxsuite/jx/commit/e69676016d7e1030b5c0aa75c99d499b7ace2822))
* **storage:** make and remove a store's optimized sizes on demand ([#1004](https://github.com/jxsuite/jx/issues/1004)) ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **storage:** make content entries from folders of photos ([0f78004](https://github.com/jxsuite/jx/commit/0f7800462e784c764843468e97ccca57cbd4806d))
* **storage:** publish the storage extension ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **studio:** connect and test S3 stores in project settings ([#992](https://github.com/jxsuite/jx/issues/992)) ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **studio:** optimize a store's images and remove unused sizes in Settings ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **studio:** set the focal point of a store's photo in the media library ([e696760](https://github.com/jxsuite/jx/commit/e69676016d7e1030b5c0aa75c99d499b7ace2822))


### Bug Fixes

* **compiler:** fail the build when a remote content source cannot be read ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **compiler:** never evaluate a template found in content ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))
* **site:** write a page's title as text ([346b9bb](https://github.com/jxsuite/jx/commit/346b9bb689350aae45219bb4db74be37c4e070dc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.3.0
    * @jxsuite/storage bumped to 1.0.0
  * devDependencies
    * @jxsuite/compiler bumped to 12.3.0
    * @jxsuite/parser bumped to 6.1.0
