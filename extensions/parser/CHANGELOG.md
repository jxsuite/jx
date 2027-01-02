# Changelog

## [7.0.2](https://github.com/jxsuite/jx/compare/parser-v7.0.1...parser-v7.0.2) (2027-01-02)


### Bug Fixes

* handle missing and broken content on built pages and on the canvas ([#1288](https://github.com/jxsuite/jx/issues/1288)) ([2356ee5](https://github.com/jxsuite/jx/commit/2356ee51af14b1c166f2bda249398a3bc6ee89d1))
* name broken front matter's line, title the preview tab, drop Invalid Date ([#1292](https://github.com/jxsuite/jx/issues/1292)) ([f27b19e](https://github.com/jxsuite/jx/commit/f27b19ead1d2d489887c38db572d579b13773081))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 2.0.6
    * @jxsuite/schema bumped to 10.1.0
  * devDependencies
    * @jxsuite/runtime bumped to 11.0.1

## [7.0.1](https://github.com/jxsuite/jx/compare/parser-v7.0.0...parser-v7.0.1) (2027-01-02)


### Bug Fixes

* **parser:** keep the comments of a Markdown block that was edited ([#1227](https://github.com/jxsuite/jx/issues/1227)) ([4ce95ce](https://github.com/jxsuite/jx/commit/4ce95cef88ab5f8ef464afa20d9b545754cbf64a))
* **parser:** keep the text of a block nobody edited when Markdown is saved ([#1213](https://github.com/jxsuite/jx/issues/1213)) ([783cf33](https://github.com/jxsuite/jx/commit/783cf33df00a0937a74d0056b5c9fea331875617))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 2.0.5
    * @jxsuite/schema bumped to 10.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 11.0.0

## [7.0.0](https://github.com/jxsuite/jx/compare/parser-v6.1.0...parser-v7.0.0) (2027-01-01)


### ⚠ BREAKING CHANGES

* **parser:** keep spaces inside CSV quotes, and an inch mark as text ([#1100](https://github.com/jxsuite/jx/issues/1100))
* **parser:** read a colon in prose as text, not an empty element ([#1099](https://github.com/jxsuite/jx/issues/1099))

### Features

* **parser:** save Markdown pages without losing content ([#1025](https://github.com/jxsuite/jx/issues/1025)) ([3391c0a](https://github.com/jxsuite/jx/commit/3391c0a0b5789a476605d44f8df6407e7564dcd8))


### Bug Fixes

* **parser:** keep a Markdown file's CRLF line endings on save ([#1103](https://github.com/jxsuite/jx/issues/1103)) ([b337b1b](https://github.com/jxsuite/jx/commit/b337b1b9e82c0bd3957cf542562f281f6726076b))
* **parser:** keep HTML comments when a Markdown file is saved ([#1143](https://github.com/jxsuite/jx/issues/1143)) ([caaf6e2](https://github.com/jxsuite/jx/commit/caaf6e2237823d3dd39b1981fa6eaaee035c57fe))
* **parser:** keep spaces inside CSV quotes, and an inch mark as text ([#1100](https://github.com/jxsuite/jx/issues/1100)) ([2f08676](https://github.com/jxsuite/jx/commit/2f086766b74575e2d2becbd266add814a646d31e))
* **parser:** keep the empty paragraphs a Markdown file writes as HTML ([#1144](https://github.com/jxsuite/jx/issues/1144)) ([f5520d3](https://github.com/jxsuite/jx/commit/f5520d30848a0d4ec8c3b3abbd1a081f5342d0d4))
* **parser:** keep the frontmatter a document has no key for ([#1145](https://github.com/jxsuite/jx/issues/1145)) ([6c5f4da](https://github.com/jxsuite/jx/commit/6c5f4da9d2497f5369d9acd891a51ed3b8036174))
* **parser:** keep the text of a footnote nothing cites ([#1098](https://github.com/jxsuite/jx/issues/1098)) ([ff22283](https://github.com/jxsuite/jx/commit/ff2228330c3a6c6a7333d03fef406a77742c955c))
* **parser:** read a colon before a digit or symbol as text ([#1146](https://github.com/jxsuite/jx/issues/1146)) ([26c2221](https://github.com/jxsuite/jx/commit/26c222113bd0b645c6244a5833594b3251f986b3))
* **parser:** read a colon in prose as text, not an empty element ([#1099](https://github.com/jxsuite/jx/issues/1099)) ([b0fcc01](https://github.com/jxsuite/jx/commit/b0fcc017fbca5c83de79d20ef0781372c96b8314))
* **parser:** read a content folder with no format by each file's extension ([#1063](https://github.com/jxsuite/jx/issues/1063)) ([cfc86c8](https://github.com/jxsuite/jx/commit/cfc86c881b1ceb76c8cbc915c8adbac64fe99757))
* **parser:** report a relationship value that is not an entry id ([#1177](https://github.com/jxsuite/jx/issues/1177)) ([d5864af](https://github.com/jxsuite/jx/commit/d5864af888ff8455668299902f9bf0555ad2fa11))
* **studio,parser:** keep a list item that holds a comma as one item ([#1166](https://github.com/jxsuite/jx/issues/1166)) ([27d3ec0](https://github.com/jxsuite/jx/commit/27d3ec0f116190e1f2e994399bea9934b7e4da17))
* **studio:** keep accents and symbols readable in slugs and names ([#1077](https://github.com/jxsuite/jx/issues/1077)) ([3e6d8a4](https://github.com/jxsuite/jx/commit/3e6d8a4962743b2b108eb846e517f64ed3b324fa))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 2.0.4
    * @jxsuite/schema bumped to 9.4.0
  * devDependencies
    * @jxsuite/runtime bumped to 10.3.0

## [6.1.0](https://github.com/jxsuite/jx/compare/parser-v6.0.2...parser-v6.1.0) (2026-12-30)


### Features

* **parser:** load content collections from an external store ([#995](https://github.com/jxsuite/jx/issues/995)) ([0f78004](https://github.com/jxsuite/jx/commit/0f7800462e784c764843468e97ccca57cbd4806d))
* **schema:** add the external store contract and the storage extension core ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))
* **storage:** make content entries from folders of photos ([0f78004](https://github.com/jxsuite/jx/commit/0f7800462e784c764843468e97ccca57cbd4806d))
* **studio:** connect and test S3 stores in project settings ([#992](https://github.com/jxsuite/jx/issues/992)) ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))


### Bug Fixes

* **compiler:** fail the build when a remote content source cannot be read ([a1fdc86](https://github.com/jxsuite/jx/commit/a1fdc866abdb0c594183f29752987cac71e4d237))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 2.0.3
    * @jxsuite/schema bumped to 9.3.0
  * devDependencies
    * @jxsuite/runtime bumped to 10.2.1

## [6.0.2](https://github.com/jxsuite/jx/compare/parser-v6.0.1...parser-v6.0.2) (2026-12-22)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 2.0.2
    * @jxsuite/schema bumped to 9.2.0
  * devDependencies
    * @jxsuite/runtime bumped to 10.2.0

## [6.0.1](https://github.com/jxsuite/jx/compare/parser-v6.0.0...parser-v6.0.1) (2026-12-21)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 2.0.1
    * @jxsuite/schema bumped to 9.1.0
  * devDependencies
    * @jxsuite/runtime bumped to 10.1.0

## [6.0.0](https://github.com/jxsuite/jx/compare/parser-v5.4.1...parser-v6.0.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* **runtime:** adopt ai-deslop 0.8 and name every shared string vocabulary once ([#942](https://github.com/jxsuite/jx/issues/942))

### Features

* **runtime:** adopt ai-deslop 0.8 and name every shared string vocabulary once ([#942](https://github.com/jxsuite/jx/issues/942)) ([6f377af](https://github.com/jxsuite/jx/commit/6f377aff65ae7803dc5e9ea77a946815b2a05ffe))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 2.0.0
    * @jxsuite/schema bumped to 9.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 10.0.0

## [5.4.1](https://github.com/jxsuite/jx/compare/parser-v5.4.0...parser-v5.4.1) (2026-12-15)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.2.1
    * @jxsuite/schema bumped to 8.5.0
  * devDependencies
    * @jxsuite/runtime bumped to 9.3.0

## [5.4.0](https://github.com/jxsuite/jx/compare/parser-v5.3.1...parser-v5.4.0) (2026-12-11)


### Features

* **studio:** keep script elements when pasting HTML source ([#919](https://github.com/jxsuite/jx/issues/919)) ([8e34e5f](https://github.com/jxsuite/jx/commit/8e34e5f53d33bfa35779f92e872a9a159f81dcbb))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.2.0
    * @jxsuite/schema bumped to 8.4.1
  * devDependencies
    * @jxsuite/runtime bumped to 9.2.1

## [5.3.1](https://github.com/jxsuite/jx/compare/parser-v5.3.0...parser-v5.3.1) (2026-12-10)


### Bug Fixes

* **content:** list only the page's language from a localized collection ([#906](https://github.com/jxsuite/jx/issues/906)) ([7861e55](https://github.com/jxsuite/jx/commit/7861e5560d09e71d9670e9994285fff3ebd4531f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.1.0
    * @jxsuite/schema bumped to 8.4.0
  * devDependencies
    * @jxsuite/runtime bumped to 9.2.0

## [5.3.0](https://github.com/jxsuite/jx/compare/parser-v5.2.3...parser-v5.3.0) (2026-12-04)


### Features

* **connector:** expand include for table-to-content references on every read path ([#820](https://github.com/jxsuite/jx/issues/820)) ([43f1647](https://github.com/jxsuite/jx/commit/43f16470a35beae2986474c185fbe1795f455852))
* **parser:** align isJxMarkdown with the documentMode hint and settle spec 3.1 ([#758](https://github.com/jxsuite/jx/issues/758)) ([ebf8719](https://github.com/jxsuite/jx/commit/ebf8719d125494adf7ed0f5aeec7dd3a62279f6b))
* **parser:** coerce entry dates and stamp mtime on every loading branch ([#759](https://github.com/jxsuite/jx/issues/759)) ([5f2b43f](https://github.com/jxsuite/jx/commit/5f2b43fac06236ec5db42e802510590e833011ab))
* **parser:** map every Markdown construct to a Jx node and unwrap tight list items ([#769](https://github.com/jxsuite/jx/issues/769)) ([c7cebff](https://github.com/jxsuite/jx/commit/c7cebffce1ad5b22ee2cad89cf4be9fd9c20fa2d))
* **parser:** restore placeholder, selection, before and after as pseudo-elements ([#770](https://github.com/jxsuite/jx/issues/770)) ([44e0050](https://github.com/jxsuite/jx/commit/44e0050544b27b2e92829e2a89eae3d5ad8d3493))
* **parser:** round-trip a repeater whatever its map template is ([#777](https://github.com/jxsuite/jx/issues/777)) ([81348ed](https://github.com/jxsuite/jx/commit/81348edb32277aafedfb75f6b45556d04bfc5e77))
* **parser:** route directive attributes by one rule on every element ([#768](https://github.com/jxsuite/jx/issues/768)) ([989bef5](https://github.com/jxsuite/jx/commit/989bef581004d1a9529d30b1f04a95592dec94a1))
* **server:** read a class's returnType through one extractor for both Studio hosts ([#827](https://github.com/jxsuite/jx/issues/827)) ([d3fa0f9](https://github.com/jxsuite/jx/commit/d3fa0f98cf9b37c962447e9f8e79a285ab5904b2))
* **studio:** draw the glyph a format class declares in the file tree and palette ([#813](https://github.com/jxsuite/jx/issues/813)) ([47e877f](https://github.com/jxsuite/jx/commit/47e877f8b2412d6b6886a5a2e872cc3dc30259dd))


### Bug Fixes

* **parser:** keep combining marks in heading anchors ([#756](https://github.com/jxsuite/jx/issues/756)) ([4d85dcf](https://github.com/jxsuite/jx/commit/4d85dcf92dbf5a518345a3919dfe3d394cfa30b7))
* **parser:** report a localized content type whose name is not URL-safe ([#762](https://github.com/jxsuite/jx/issues/762)) ([27945f0](https://github.com/jxsuite/jx/commit/27945f0e4f50ef108b3617eaa17e7d6f5fb07152))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.17
    * @jxsuite/schema bumped to 8.3.0
  * devDependencies
    * @jxsuite/runtime bumped to 9.1.0

## [5.2.3](https://github.com/jxsuite/jx/compare/parser-v5.2.2...parser-v5.2.3) (2026-11-23)


### Bug Fixes

* **schema:** className and hidden admit a $ref, as the schema already says ([#735](https://github.com/jxsuite/jx/issues/735)) ([170bac9](https://github.com/jxsuite/jx/commit/170bac96ac8ef74f8e9d23aabb676554214fd889))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.16
    * @jxsuite/schema bumped to 8.2.1
  * devDependencies
    * @jxsuite/runtime bumped to 9.0.3

## [5.2.2](https://github.com/jxsuite/jx/compare/parser-v5.2.1...parser-v5.2.2) (2026-11-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.15
    * @jxsuite/schema bumped to 8.2.0
  * devDependencies
    * @jxsuite/runtime bumped to 9.0.2

## [5.2.1](https://github.com/jxsuite/jx/compare/parser-v5.2.0...parser-v5.2.1) (2026-11-17)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.14
    * @jxsuite/schema bumped to 8.1.0
  * devDependencies
    * @jxsuite/runtime bumped to 9.0.1

## [5.2.0](https://github.com/jxsuite/jx/compare/parser-v5.1.0...parser-v5.2.0) (2026-11-15)


### Features

* **parser:** an entry can name its collection's asset by published address ([485b946](https://github.com/jxsuite/jx/commit/485b946e5be737891f311676249cba2e94803194))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.13
    * @jxsuite/schema bumped to 8.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 9.0.0

## [5.1.0](https://github.com/jxsuite/jx/compare/parser-v5.0.2...parser-v5.1.0) (2026-11-15)


### Features

* **parser:** an entry can name its collection's asset by published address ([485b946](https://github.com/jxsuite/jx/commit/485b946e5be737891f311676249cba2e94803194))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.12
    * @jxsuite/schema bumped to 7.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 8.0.0

## [5.0.2](https://github.com/jxsuite/jx/compare/parser-v5.0.1...parser-v5.0.2) (2026-11-14)


### Bug Fixes

* keep CI green on the dependency bumps ([97000ad](https://github.com/jxsuite/jx/commit/97000adb60a24f7ff073df267a4c8d76900bbf04))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.11
    * @jxsuite/schema bumped to 6.0.2
  * devDependencies
    * @jxsuite/runtime bumped to 7.1.0

## [5.0.1](https://github.com/jxsuite/jx/compare/parser-v5.0.0...parser-v5.0.1) (2026-11-13)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.10
    * @jxsuite/schema bumped to 6.0.1
  * devDependencies
    * @jxsuite/runtime bumped to 7.0.1

## [5.0.0](https://github.com/jxsuite/jx/compare/parser-v4.3.4...parser-v5.0.0) (2026-11-12)


### ⚠ BREAKING CHANGES

* **studio:** Preview is removed; Edit draws live data and Open in Browser runs the page ([#652](https://github.com/jxsuite/jx/issues/652))

### Features

* **studio:** Preview is removed; Edit draws live data and Open in Browser runs the page ([#652](https://github.com/jxsuite/jx/issues/652)) ([d0d9316](https://github.com/jxsuite/jx/commit/d0d9316aa6c7c3652122bf0c8fef1967b4bc2258))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.9
    * @jxsuite/schema bumped to 6.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 7.0.0

## [4.3.4](https://github.com/jxsuite/jx/compare/parser-v4.3.3...parser-v4.3.4) (2026-11-11)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.8
    * @jxsuite/schema bumped to 5.6.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.3.0

## [4.3.3](https://github.com/jxsuite/jx/compare/parser-v4.3.2...parser-v4.3.3) (2026-11-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.7
    * @jxsuite/schema bumped to 5.5.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.2.2

## [4.3.2](https://github.com/jxsuite/jx/compare/parser-v4.3.1...parser-v4.3.2) (2026-11-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.6
    * @jxsuite/schema bumped to 5.4.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.2.1

## [4.3.1](https://github.com/jxsuite/jx/compare/parser-v4.3.0...parser-v4.3.1) (2026-11-07)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.5
    * @jxsuite/schema bumped to 5.3.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.2.0

## [4.3.0](https://github.com/jxsuite/jx/compare/parser-v4.2.0...parser-v4.3.0) (2026-11-06)


### Features

* **content:** let a project say what holds an entry back ([#548](https://github.com/jxsuite/jx/issues/548)) ([00044a9](https://github.com/jxsuite/jx/commit/00044a9263b36fdb6cba36757e91c767b51cf3af))
* **studio:** offer a repeater item's fields in the From data picker ([#539](https://github.com/jxsuite/jx/issues/539)) ([2063bfc](https://github.com/jxsuite/jx/commit/2063bfcd42861fa965ff248faf61b005c29683d2))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.4
    * @jxsuite/schema bumped to 5.2.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.1.0

## [4.2.0](https://github.com/jxsuite/jx/compare/parser-v4.1.2...parser-v4.2.0) (2026-11-04)


### Features

* **site:** page a list into numbered routes, and query collections by path and by reference ([#535](https://github.com/jxsuite/jx/issues/535)) ([7b838fc](https://github.com/jxsuite/jx/commit/7b838fcc43b1f5e25f6dc348c3ae5fc418ff75f0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.3
    * @jxsuite/schema bumped to 5.1.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.0.2

## [4.1.2](https://github.com/jxsuite/jx/compare/parser-v4.1.1...parser-v4.1.2) (2026-10-29)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.2
    * @jxsuite/schema bumped to 5.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.0.1

## [4.1.1](https://github.com/jxsuite/jx/compare/parser-v4.1.0...parser-v4.1.1) (2026-10-27)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.1
    * @jxsuite/schema bumped to 4.1.0
  * devDependencies
    * @jxsuite/runtime bumped to 6.0.0

## [4.1.0](https://github.com/jxsuite/jx/compare/parser-v4.0.1...parser-v4.1.0) (2026-10-23)


### Features

* **desktop:** Mac App Store channel (mas target, sandbox entitlements, TestFlight lane) ([#475](https://github.com/jxsuite/jx/issues/475)) ([2aab641](https://github.com/jxsuite/jx/commit/2aab641f73e817c72c2689e87c3c481ed2b266a9))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @jxsuite/runtime bumped to 5.2.0

## [4.0.1](https://github.com/jxsuite/jx/compare/parser-v4.0.0...parser-v4.0.1) (2026-10-21)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @jxsuite/runtime bumped to 5.1.0

## [4.0.0](https://github.com/jxsuite/jx/compare/parser-v3.0.0...parser-v4.0.0) (2026-10-21)


### ⚠ BREAKING CHANGES

* **desktop:** installed Electrobun builds cannot update into this app; reinstall once.

### Features

* **desktop:** replace Electrobun with Electron, packaged with electron-builder ([#465](https://github.com/jxsuite/jx/issues/465)) ([1cd8130](https://github.com/jxsuite/jx/commit/1cd813071e3487cb6640f7f0aa92ec9295b53a9c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 1.0.0

## [3.0.0](https://github.com/jxsuite/jx/compare/parser-v2.0.1...parser-v3.0.0) (2026-10-17)


### ⚠ BREAKING CHANGES

* a single-expression Shape 3 entry is no longer always a string; "${state.count}" is now the number, not its text.

### Bug Fixes

* cold-open component timeouts, shell-preview 403s, and typed single-expression state templates ([#460](https://github.com/jxsuite/jx/issues/460)) ([28a0047](https://github.com/jxsuite/jx/commit/28a0047282453277dd2f410edb9b63c38b4a50f8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.13
    * @jxsuite/schema bumped to 4.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 5.0.0

## [2.0.1](https://github.com/jxsuite/jx/compare/parser-v2.0.0...parser-v2.0.1) (2026-10-11)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @jxsuite/runtime bumped to 4.1.0

## [2.0.0](https://github.com/jxsuite/jx/compare/parser-v1.8.2...parser-v2.0.0) (2026-10-06)


### ⚠ BREAKING CHANGES

* **parser:** three defaults change for a content type that declares none of the new options. Callouts are on: a blockquote that begins with a GitHub alert marker renders as a callout, and alerts set to false keeps the blockquote. A README.md in a subfolder has its folder's id, so a path-based URL moves from /x/sub/README/ to /x/sub/. A dollar-brace sequence in Markdown text is kept as written instead of being evaluated as a template, as are image descriptions and callout titles.

### Features

* **parser:** support an Obsidian vault as a content collection ([#426](https://github.com/jxsuite/jx/issues/426)) ([6e2ca4a](https://github.com/jxsuite/jx/commit/6e2ca4a08d6c0277e09a80e5524a81c4a6c9ee74))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.12
    * @jxsuite/schema bumped to 3.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 4.0.3

## [1.8.2](https://github.com/jxsuite/jx/compare/parser-v1.8.1...parser-v1.8.2) (2026-09-29)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.11
    * @jxsuite/schema bumped to 2.3.0
  * devDependencies
    * @jxsuite/runtime bumped to 4.0.2

## [1.8.1](https://github.com/jxsuite/jx/compare/parser-v1.8.0...parser-v1.8.1) (2026-09-14)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @jxsuite/runtime bumped to 4.0.1

## [1.8.0](https://github.com/jxsuite/jx/compare/parser-v1.7.0...parser-v1.8.0) (2026-09-14)


### Features

* **parser:** the popover states reach Jx Markdown ([3c310fb](https://github.com/jxsuite/jx/commit/3c310fb52a840dd812ca6ea93eb7c2e0f0ad8909))
* popovers become a first-class thing the canvas can open, and a rule it can check ([63e5916](https://github.com/jxsuite/jx/commit/63e5916c7aa1b41771bed4029960192582b52c0f))
* Studio's chrome is Jx documents over a native kit; Spectrum is removed ([035778f](https://github.com/jxsuite/jx/commit/035778fa8bed3d45875643f9e811a066d2a933bc))
* **studio:** Adobe Spectrum is removed ([5474e07](https://github.com/jxsuite/jx/commit/5474e0788a637089aead2c94f43b12fce0237fb1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.10
    * @jxsuite/schema bumped to 2.2.0
  * devDependencies
    * @jxsuite/runtime bumped to 4.0.0

## [1.7.0](https://github.com/jxsuite/jx/compare/parser-v1.6.0...parser-v1.7.0) (2026-08-30)


### Features

* **parser,schema,server:** a format may declare rewrite, repairing a reference a CSV row names ([d61c756](https://github.com/jxsuite/jx/commit/d61c756ae3366d24769967be2b2057715bb73179))
* **parser,schema,server:** a format may declare rewrite, repairing a reference a CSV row names ([3bb1c59](https://github.com/jxsuite/jx/commit/3bb1c5965a54a4371cdad856d6119cd752c12721)), closes [#246](https://github.com/jxsuite/jx/issues/246)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.9
    * @jxsuite/schema bumped to 2.1.0
  * devDependencies
    * @jxsuite/runtime bumped to 3.1.0

## [1.6.0](https://github.com/jxsuite/jx/compare/parser-v1.5.6...parser-v1.6.0) (2026-08-27)


### Features

* **studio:** choose a format on New File, convert between formats, and inherit a collection's ([b206983](https://github.com/jxsuite/jx/commit/b2069834dc6f586aef9eed5c620e4378d5c46c22))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.8
    * @jxsuite/schema bumped to 2.0.0
  * devDependencies
    * @jxsuite/runtime bumped to 3.0.0

## [1.5.6](https://github.com/jxsuite/jx/compare/parser-v1.5.5...parser-v1.5.6) (2026-08-26)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.7
    * @jxsuite/schema bumped to 1.9.0
  * devDependencies
    * @jxsuite/runtime bumped to 2.1.0

## [1.5.5](https://github.com/jxsuite/jx/compare/parser-v1.5.4...parser-v1.5.5) (2026-08-25)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.6
    * @jxsuite/schema bumped to 1.8.1
  * devDependencies
    * @jxsuite/runtime bumped to 2.0.5

## [1.5.4](https://github.com/jxsuite/jx/compare/parser-v1.5.3...parser-v1.5.4) (2026-08-24)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @jxsuite/runtime bumped to 2.0.4

## [1.5.3](https://github.com/jxsuite/jx/compare/parser-v1.5.2...parser-v1.5.3) (2026-08-23)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @jxsuite/runtime bumped to 2.0.3

## [1.5.2](https://github.com/jxsuite/jx/compare/parser-v1.5.1...parser-v1.5.2) (2026-08-21)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.5
    * @jxsuite/schema bumped to 1.8.0
  * devDependencies
    * @jxsuite/runtime bumped to 2.0.2

## [1.5.1](https://github.com/jxsuite/jx/compare/parser-v1.5.0...parser-v1.5.1) (2026-08-21)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.4
    * @jxsuite/schema bumped to 1.7.0
  * devDependencies
    * @jxsuite/runtime bumped to 2.0.1

## [1.5.0](https://github.com/jxsuite/jx/compare/parser-v1.4.1...parser-v1.5.0) (2026-08-19)


### Features

* **compiler:** date a generated route by its entry, not by the template ([a3afe54](https://github.com/jxsuite/jx/commit/a3afe54d59a7cf487947e0fca31c9f6b97db8c92))
* **compiler:** negotiate a locale, expand {locale} sources, and check prefix-always ([8477348](https://github.com/jxsuite/jx/commit/84773489bcef6cbb4c820351ca9d379c8e97fe77))
* **feed:** Atom and JSON Feed from content collections ([345c10c](https://github.com/jxsuite/jx/commit/345c10cb9cf83cef2012e92642dde20b0ee60d10))
* **i18n:** a collection is localized end to end, and a starter proves it ([22661a6](https://github.com/jxsuite/jx/commit/22661a6845f211362280bba71b3cee0bb5d7f809))
* **i18n:** format for a language, and count what a reader sees ([c2215e1](https://github.com/jxsuite/jx/commit/c2215e1b30934885f94c8d30b3d0812861226fc5))
* **i18n:** multilingual sites, end to end — framework, Studio, extensions and a starter ([1a4cbbc](https://github.com/jxsuite/jx/commit/1a4cbbc45be89a4a998e2fdf9b244e2979e538ba))
* **schema,runtime,compiler,studio:** a tag can be chosen at element creation ([f557ed3](https://github.com/jxsuite/jx/commit/f557ed3c7dd6baac42b0e73b85c12863eef917ae))
* **schema:** parse media types, and enforce I-JSON at the document boundary ([068811e](https://github.com/jxsuite/jx/commit/068811e83278b0b55d82dd2e88ff838bfabfd05e))
* **studio:** the Named Shell — P0–P8, the full UX redesign ([c8c3452](https://github.com/jxsuite/jx/commit/c8c345213307f2383ed5c4251ca6b388c8489504))


### Bug Fixes

* **parser:** localized content never reached its own locale's asset mount ([ff15172](https://github.com/jxsuite/jx/commit/ff1517233e4d5b685009e4f47b8bded295c9a186))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.3
    * @jxsuite/schema bumped to 1.6.0
  * devDependencies
    * @jxsuite/runtime bumped to 2.0.0

## [1.4.1](https://github.com/jxsuite/jx/compare/parser-v1.4.0...parser-v1.4.1) (2026-07-30)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.2
    * @jxsuite/schema bumped to 1.5.0
  * devDependencies
    * @jxsuite/runtime bumped to 1.3.2

## [1.4.0](https://github.com/jxsuite/jx/compare/parser-v1.3.0...parser-v1.4.0) (2026-07-24)


### Features

* support external/relative asset files ([7cbe138](https://github.com/jxsuite/jx/commit/7cbe138a1f2ecaa77599ca7112162b526e7bd5bc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.1
    * @jxsuite/schema bumped to 1.4.0
  * devDependencies
    * @jxsuite/runtime bumped to 1.3.1

## [1.3.0](https://github.com/jxsuite/jx/compare/parser-v1.2.0...parser-v1.3.0) (2026-07-22)


### Features

* enforce truthful marketing claims and add the missing LICENSE ([6e235b5](https://github.com/jxsuite/jx/commit/6e235b562d8b494afa3e8509b6bb98e4c2e3d9c6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.4.0
    * @jxsuite/schema bumped to 1.3.0
  * devDependencies
    * @jxsuite/runtime bumped to 1.3.0

## [1.2.0](https://github.com/jxsuite/jx/compare/parser-v1.1.0...parser-v1.2.0) (2026-07-18)


### Features

* **compiler:** sidecar bundling, extension emit capability, heading anchors ([a360333](https://github.com/jxsuite/jx/commit/a3603333937364ba7753b72ec6bf77138cbe7e42))
* **parser:** build-time syntax highlighting for markdown code fences ([947ce7f](https://github.com/jxsuite/jx/commit/947ce7fb99b4c5062f69e15c9b15388446ef1392))
* **parser:** build-time syntax highlighting for markdown code fences ([b9298f5](https://github.com/jxsuite/jx/commit/b9298f5b443edc2ed2f951142e7dd4c70d3bfb7e))
* search package ([e8966f3](https://github.com/jxsuite/jx/commit/e8966f35ba0e1b6dd0da23526ef1a00631ad80d6))


### Bug Fixes

* **tests:** tsc errors — typed children access in highlight tests, colorScheme in stylebook message ([e8c3dc1](https://github.com/jxsuite/jx/commit/e8c3dc156f4ab894db2c24b9682256319bac3a72))
* verification findings — real &lt;th&gt; table headers, search-button name, dead hero binding ([750b5fc](https://github.com/jxsuite/jx/commit/750b5fc90417805d9b69368bf95174ca549decb6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.3.1
    * @jxsuite/schema bumped to 1.2.0
  * devDependencies
    * @jxsuite/runtime bumped to 1.2.0

## [1.1.0](https://github.com/jxsuite/jx/compare/parser-v1.0.0...parser-v1.1.0) (2026-07-17)


### Features

* **docs,parser:** /docs platform — nested ids, nav sidebar, traceability, generated references ([9282436](https://github.com/jxsuite/jx/commit/9282436f0e91ef7b8c11039f6a11aabf5147dafa))
* **studio:** spreadsheet grid editor — CSV grid tabs with batch save ([b0bd0dc](https://github.com/jxsuite/jx/commit/b0bd0dccb72a9541c77b877154783f376cd540fa))


### Bug Fixes

* **studio,compiler,parser,protocol,auth:** keep the promises the docs audit surfaced ([86740a9](https://github.com/jxsuite/jx/commit/86740a9364079016dd411682bc67ac75bc39e89a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @jxsuite/markup bumped to 0.3.0
    * @jxsuite/schema bumped to 1.1.0
  * devDependencies
    * @jxsuite/runtime bumped to 1.1.0

## [1.0.0](https://github.com/jxsuite/jx/compare/parser-v0.35.1...parser-v1.0.0) (2026-07-13)

### ⚠ BREAKING CHANGES

- move @jxsuite/parser to the extensions/ tree

### Features

- move @jxsuite/parser to the extensions/ tree ([4157381](https://github.com/jxsuite/jx/commit/4157381e83719359c2980e1f9cded4a5c907c463))

### Dependencies

- The following workspace dependencies were updated
  - dependencies
    - @jxsuite/markup bumped to 0.2.0
    - @jxsuite/schema bumped to 1.0.0
  - devDependencies
    - @jxsuite/runtime bumped to 1.0.0

## [0.35.1](https://github.com/jxsuite/jx/compare/parser-v0.35.0...parser-v0.35.1) (2026-07-07)

### Dependencies

- The following workspace dependencies were updated
  - dependencies
    - @jxsuite/schema bumped to 0.35.0
  - devDependencies
    - @jxsuite/runtime bumped to 0.34.2

## [0.35.0](https://github.com/jxsuite/jx/compare/parser-v0.34.0...parser-v0.35.0) (2026-07-06)

### Features

- **studio:** agentic ai history switcher, modern UI/UX ([ee60066](https://github.com/jxsuite/jx/commit/ee6006649568f1ea5a2cebb0c1bfe5a4e8ac8044))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @jxsuite/runtime bumped to 0.34.1
