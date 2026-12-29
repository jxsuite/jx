# Changelog

## 1.0.0 (2026-12-29)


### Features

* **compiler:** build a site's media from an external store ([#994](https://github.com/jxsuite/jx/issues/994)) ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **parser:** load content collections from an external store ([#995](https://github.com/jxsuite/jx/issues/995)) ([0f78004](https://github.com/jxsuite/jx/commit/0f7800462e784c764843468e97ccca57cbd4806d))
* **schema:** add the external store contract and the storage extension core ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **schema:** describe stored sizes and store delivery ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **storage-s3:** publish the S3 storage provider ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **storage:** add google drive as a storage provider ([#1000](https://github.com/jxsuite/jx/issues/1000)) ([61f4107](https://github.com/jxsuite/jx/commit/61f4107171eb036935b7fa344c53a38f2b208947))
* **storage:** make content entries from folders of photos ([0f78004](https://github.com/jxsuite/jx/commit/0f7800462e784c764843468e97ccca57cbd4806d))
* **storage:** publish the storage extension ([2f12906](https://github.com/jxsuite/jx/commit/2f12906de55ccb1746c550e822f0dcdb2f677976))
* **studio:** connect and test S3 stores in project settings ([#992](https://github.com/jxsuite/jx/issues/992)) ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **studio:** let a provider narrow or leave out a section's settings ([61f4107](https://github.com/jxsuite/jx/commit/61f4107171eb036935b7fa344c53a38f2b208947))


### Bug Fixes

* **compiler:** fail the build when a remote content source cannot be read ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **server:** give a store an added file's media type by its extension ([61f4107](https://github.com/jxsuite/jx/commit/61f4107171eb036935b7fa344c53a38f2b208947))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/schema bumped to 9.3.0
