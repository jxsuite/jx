---
title: "Media"
description: "Find, upload, edit, rename, duplicate and delete your site's images, video, audio, documents and fonts in the Media workspace."
spec:
  - site-architecture.md#9
  - site-architecture.md#9.4
  - studio.md#9.3
  - studio.md#9.5
  - studio.md#22.6
  - storage.md#9
code:
  - packages/studio/src/files/media-upload.ts
  - packages/studio/src/files/media-meta.ts
  - packages/studio/src/files/font-meta.ts
  - packages/studio/src/files/font-parse.ts
  - packages/studio/src/files/media-record.ts
  - packages/site/src/xmp-packet.ts
  - packages/site/src/xmp-containers.ts
  - packages/studio/src/files/media-paths.ts
  - packages/studio/src/files/media-usage.ts
  - packages/studio/src/media/media-library.ts
  - packages/studio/src/media/media-backend.ts
  - packages/studio/src/media/media-library-model.ts
  - packages/studio/src/media/media-commands.ts
  - packages/studio/src/surfaces/media-library.ts
  - packages/studio/src/surfaces/media-pick-dialog.ts
  - packages/studio/src/ui/media-picker.ts
  - packages/studio/src/surfaces/media-field.ts
  - packages/studio/src/editor/file-drop-action.ts
  - packages/studio/src/surfaces/media-browser.ts
  - packages/studio/src/editor/file-drop-action.ts
  - packages/studio/src/canvas/asset-refs.ts
  - packages/studio/src/canvas/asset-resolve.ts
  - packages/studio/src/media/media-pane.ts
  - packages/studio/src/surfaces/media-pane.ts
  - packages/studio/src/media/media-open.ts
  - packages/studio/src/media/image-editor.ts
  - packages/studio/src/media/image-recipe.ts
  - packages/studio/src/media/image-format.ts
  - packages/studio/src/media/image-bake.ts
  - packages/studio/src/surfaces/image-editor.ts
---

# Media

Your site's media (images, video, audio, PDFs, and fonts) lives in your project alongside everything else. The **Media** workspace is where you find it, add to it and tidy it up: click **Media** in the top bar, or press :kbd[⌘3]. You can also add media from wherever you already are: drag a file onto the page you are designing or onto a folder in the Files panel, or click **Upload** on any image field.

## The Media workspace

The Media workspace shows every media file in the project in three columns: filters on the left, a grid of tiles in the middle, and the selected file's details on the right. It lists everything under `public/` and every collection's `images/` folder, so a picture you uploaded to a blog post is here too.

![The Media workspace, with a file being dragged onto it to upload](https://jxsuite.com/content/docs/images/media-upload.png)

- **Filters**: **All media**, **Images**, **Video**, **Audio**, **Documents** and **Fonts**, each with its count; **Missing alt text**, the pictures that could carry alt text and have none (see [Alt text and tags](#alt-text-and-tags)); and **Unused**, the files no page, component or entry refers to. Unused has no number until you choose it: Studio then asks the reference search about every file, one at a time, and the count appears when the last answer is in. The search reads the project once and answers every file from what it read, so even a library of hundreds of images is counted in seconds. Choosing another filter stops the count, and the answers already in are kept for the next time you choose Unused. A file whose search failed is never counted as unused. Saving, renaming or deleting a document asks again, so a picture you have just placed on a page leaves Unused.
- **Tags**: below the filters, one entry per tag your files carry, with how many carry it. Choose one to list those files.
- **Search and sort**: the search field matches a file's name, its alt text and its tags, so typing `b` finds the files with a `b` in their name rather than every file under `public/`. Sort by **Newest**, **Name** or **Size** (largest first). The details pane follows what the grid shows: a search or a filter that hides the selected file hides its details too, and clearing it brings both back.
- **Fonts**: a font is listed under the name it declares, such as _Source Sans 3_, with a sample set in its own face. Web fonts often come split by script, so a file without basic Latin letters says which script it holds (_Source Sans 3 · Cyrillic_) and shows letters from it. Hover over the tile for the full name and the file name; the details pane shows both too, and search finds either.
- **The grid**: thumbnails load as their tiles scroll into view. Click a tile to select it, or :kbd[Tab] onto the grid, which selects the tile it lands on. Use the arrow keys to move the selection (:kbd[Home] and :kbd[End] go to the ends of a row, with :kbd[Ctrl] to the ends of the grid), and press :kbd[Enter] or double-click to open the file in its viewer.

The **Unused** filter appears only when your project's host can search references. A host that cannot is never shown a filter that would always answer "nothing".

### The details pane

Select a file and the right-hand pane describes it:

- **A preview**: the picture, a player for video and audio, or a font set in its own face, with its file name under the font's own.
- **What it is**: its kind, its pixel dimensions once the picture has loaded, its size on disk, and when it was last modified. An SVG's dimensions are the ones the file declares (its `width` and `height`, or its `viewBox`), and an SVG that declares no size shows none. Anything Studio hasn't been told is left out rather than shown as a zero.
- **Alt text** and **Tags**, for a picture (see [Alt text and tags](#alt-text-and-tags)).
- **Site URL**: the address a document writes for this file, with a **Copy** button. A file at `public/media/hero.jpg` is referenced `/media/hero.jpg`, a string that is not its path, and writing the path instead is the commonest way an image goes missing from a page. A name holding `#`, `?` or `%` is written encoded, so `my hero #1.png` is referenced `/my%20hero%20%231.png`: written as typed, a browser would read only as far as the `#`.
- **Used on**: every document that refers to the file, with a count each, headed by a line such as _Used on 2 pages and 1 other file_ or, when no page uses it directly, _Used in 1 file_ (a layout or component, say). Click one to open it.
- **Replace**, **Open in viewer**, **Edit image** (for an image Studio can [edit](#edit-an-image)), **Rename**, **Duplicate** and **Delete**.

Right-click a tile to select it and reach the same actions without moving to the pane: **Open in Viewer**, **Edit Image**, **Copy Site URL**, **Rename…**, **Duplicate**, **Replace…** and **Delete**. Each does exactly what its button in the details pane does. The media picker you open from a field has no tile menu; double-click a tile there to use it.

**Replace** swaps a file's contents and keeps its name. Pick the new file and Studio writes it over the old one at the same path, so every page, component and entry that uses it shows the new picture straight away, with nothing to re-link. It is the one way Studio writes over an existing file with a file you chose; [editing an image](#edit-an-image) is the other overwrite, with pixels Studio worked out from the ones already there. The new file has to be the same type as the old one (a JPEG for a JPEG, an SVG for an SVG), because the address stays the same and a page asking for `hero.jpg` cannot show a PNG. To swap in a different type, upload it as a new file and point the pages at it.

**Rename** changes a file's name and keeps it in its folder. The dialog says how many references Studio will rewrite for you, so every page, component and entry that uses the file goes on showing it, and an open tab follows the file (a pending [image edit](#edit-an-image) included). The name has to keep the file's type, because a rename doesn't convert anything: `hero.jpg` can become `banner.jpg` or `banner.jpeg`, not `banner.png`. It also can't be a name already in that folder, in any mix of capitals, since that would overwrite the other file. To move a file to another folder, drag it in the Files panel.

**Duplicate** makes a copy beside the original and selects it: `hero.jpg` becomes `hero-copy.jpg`, then `hero-copy-1.jpg`, and it never overwrites anything. Nothing refers to the copy yet, so it starts out **Unused**. It copies the file as it is on disk: a pending image edit stays with its own tab until you save it. A host that cannot read a file's raw bytes doesn't offer Duplicate.

**Delete** asks first, and says what it would break (see [Deleting media](#deleting-media) below). The keyboard goes back to the grid afterwards, which selects the file it lands on. Deleting the last file in `public/media/`, or in a collection's `images/` folder, removes that folder too: Studio made it for your uploads, so it does not leave it behind empty. A folder you made yourself stays.

### Alt text and tags

A picture's alt text and tags are kept **inside the picture file**, in the standard metadata fields photo tools already use: alt text in the IPTC **Alt Text (Accessibility)** field and tags as its **Keywords** (`dc:subject`). Nothing is stored beside the file, so a picture keeps its description when you rename it, move it, copy it into another project or open it in another program, and alt text and keywords written by a photo tool such as Lightroom show up here too.

Type in **Alt text** and press :kbd[Tab], click away or press :kbd[⌘S] to save it. Reloading or closing the window while you are typing asks you to confirm, and saves what you typed. These changes are written straight to the picture file, so :kbd[⌘Z] does not take them back. Type a tag in **Add a tag** and press :kbd[Enter], or pick one other files already carry (leaving the field or pressing :kbd[⌘S] adds it too); the **×** on a tag removes it. Each change rewrites the file at the same address, so the pages that use it are untouched, and the keyboard stays on the field you moved to. If the change takes the file out of the filter or search you are looking at (adding alt text under **Missing alt text**, say), the keyboard goes to the grid. Everything else in the file's metadata is kept: a camera's settings, a copyright notice, a translation of the alt text into another language.

JPEG, PNG, WebP and SVG files can carry alt text and tags. Other formats (GIF and AVIF, for instance) cannot, and the details pane says so instead of offering fields. **Missing alt text** lists only pictures you can fix here, so a GIF is never counted, and neither is a file whose metadata could not be read: Studio says why and leaves that file alone rather than writing over something it did not understand.

Studio reads every picture's alt text and tags in the background while the Media workspace or a media picker is open, two files at a time, and remembers them until a file changes. **Missing alt text** and the **Tags** list appear with their counts once every file has been read; choose either before then and the grid says it is still reading.

**Replace** and [saving an edited image](#edit-an-image) keep the alt text, tags and focal point: the new picture is written with the old one's, unless the file you chose carries its own.

### Focal point

A picture's **focal point** is the spot a page should keep in view when it crops the picture to fit a box (an image drawn with `object-fit: cover`, for example a card thumbnail or a wide banner). Select a picture and click it under **Focal point** in the details pane, or type the position as percentages in **Across (%)** and **Down (%)**. **Clear** removes it.

Like alt text, the focal point is kept inside the file, as an IPTC **image region** with the role _area of interest_, so it travels with the picture and other tools can read it. Other regions in the file, such as faces a photo tool marked, are kept.

When you build the site, every image whose file has a focal point gets it as its `object-position`, unless you set `object-position` on that image yourself. [Editing the image](#edit-an-image) moves the point with the picture: it turns and mirrors with it, and a crop that leaves the point out removes it.

This is the picture's own description, kept with the file. The text a page shows is still the `alt` on each image element, which you set in the Inspector, because the same picture can mean different things in different places. When you place a picture on a page, by dropping a file on the canvas or dragging it from the Site panel, the new image starts with the file's alt text, which you can then change for that page. Changing it there does not change the file.

## Files in an external store

A project can keep media outside the repository, in an [external store](/docs/framework/site/external-stores) such as an S3 bucket, a Google Drive folder or a WebDAV directory. When it does, a **Location** list appears above the filters, with **Project** and each store by name.

Choose a store and the grid shows its top folder. Double-click a folder, or press :kbd[Enter] on it, to open it, and use the path above the grid to go back up. A very large folder arrives in parts: **Show more** reads the next one. The filters and the search look at what has been read of the folder you have open.

Every media picker has the same **Location** choice, and opens where you last looked.

**Upload**, or a drop on the grid, adds to the folder you have open. A photo wider than the store's own limit is made smaller first, and its optimized sizes are made in the background and never listed. You can replace, rename, duplicate, edit and delete a store's files, and set their alt text, tags and focal point, as you do for the project's own. A store whose key can only read offers none of this.

:::doc-warning
Your published site may load files straight from the store. Renaming or deleting one then affects the live site at once, and Studio says so before you confirm. A store's files aren't in source control, so there is no way back from Studio.
:::

If a store is set to take the project's uploads, a media field's **Upload**, a drop on the canvas and **Add new › Media** send files there instead of into the project. The message after each upload says where it went.

If a store can't be read, the grid says why and offers **Try again**.

## Upload into the Media workspace

Click **Upload** in the Media workspace's toolbar, or drop files anywhere on it. Uploads land in `public/media/`, or in the store folder you have open; the Upload button's tooltip names that folder before you press it, and there is no folder to choose. The first file you upload is selected once it arrives and scrolled into view, wherever the sort puts it, so the details pane shows what you added. **Add new › Media** (:kbd[⌘N]) uploads to the same place and then shows you the Media workspace with the upload selected.

Only the kinds of file the workspace lists are uploaded: images, video, audio, PDFs and fonts. Drop a text file or a spreadsheet along with your pictures and Studio skips it and says which files it left out, rather than adding something you would never see here.

You can also run **Upload Media…** from the command palette (:kbd[⌘K], then `>`), which opens the same file picker. **Rename Media File…** and **Duplicate Media File** are there too, for a script or a shortcut that names a file's path.

## Drag onto the canvas

Drag an image from your desktop onto the page:

- **Onto empty space**: Studio uploads it and drops an image in at that spot. You'll see the same insertion line you get when dragging an element from the Insert palette. The new image is selected, and it arrives without alt text: Studio cannot know what the picture shows, so the accessibility check lists it as missing until you describe it in the Inspector.
- **Onto an image that's already there**: the picture is highlighted, and dropping swaps it for the new one. Nothing else about the element changes: its size, alt text, and styling all stay put.

Video, audio, and other files work too. A video becomes a `<video>` player, audio becomes an `<audio>` player, and anything else (a PDF, say) becomes a download link labelled with the filename. Drop several files at once and they land in order.

Media that is already in the project, fonts aside, is in the **Media** section of the [Site panel](/docs/studio/interface#the-site-panel): drag a thumbnail onto the canvas and it lands as an image (or, for a document, a link) pointing at the file. Its **Open Media** link switches to the Media workspace.

:::doc-tip
Dropping onto a component that takes a single image (a card with a cover picture, for instance) replaces that picture, not the whole component. Dropping an image onto a video sets its poster frame, since a video's own `src` is the movie.
:::

## Choose media for a field

Studio asks for an image or file in several places: an image's **Content** view, a frontmatter field, and the Icon, social-image and structured-data image fields in **[Search appearance](/docs/studio/editing/frontmatter)**. Every one of them has a browse button and an **Upload** button.

The browse button opens a compact list: a search box over the project's media, matched on name or path, with a thumbnail for every image. It lists the first 50 files, and **Show N more** at the foot of the list lists the next 50, so every file the Media workspace has can be reached from here. A field that holds a picture lists only images. It opens above whatever surface it was called from, so it works the same in a panel and in a window like Search appearance.

![The media picker popover open over an image field, showing the search field and thumbnail list](https://jxsuite.com/content/docs/images/media-picker.png)

Its last row, **Browse all media…** (**Browse all images…** for a picture field), opens the Media workspace's own library in a dialog: the same filters, search and grid. Double-click a file, or select it and click **Use**, to fill the field in. **Cancel** leaves the field as it was. You can upload into the dialog too, and the new file is selected ready to use. It lands where the field's own **Upload** would put it (see [Where your files go](#where-your-files-go)), so a picture chosen for a blog post stays with that post.

**Upload** beside the field picks a file, adds it to the project and fills the field in for you.

## Drag into the Files panel

Drag files onto any folder in the Files panel and they upload into that folder. The folder highlights as you hover it, and expands once the files land. Dropping onto a file puts the upload beside it, in the same folder. Dropping onto empty space in the panel puts it at the top level of your project. (Files is a developer panel: run **Show Files** from :kbd[⌘K] to open it, or turn on **Show developer panels** in Preferences › Appearance to keep it on the rail.)

You can also right-click a folder and choose **Upload Files…** to pick from a dialog instead.

## Where your files go

When you don't pick a folder yourself, Studio decides from what you're editing:

| You're editing             | Files land in                  | Referenced as       |
| -------------------------- | ------------------------------ | ------------------- |
| A content collection entry | `content/<collection>/images/` | `./images/hero.jpg` |
| Anything else              | `public/media/`                | `/media/hero.jpg`   |

Everything in `public/` is served from your site's root, so `public/media/hero.jpg` becomes `/media/hero.jpg` on the published site. `public/media/` is only the default: a file you put anywhere else under `public/` is published and listed exactly the same. Media kept beside a content entry travels with it, which is useful when a blog post's pictures belong to that post rather than to the site as a whole. The folder layout is documented in [Site architecture](/docs/framework/site).

A post's own pictures are written the way any markdown editor expects (`./images/hero.jpg`, relative to the post), so the file still reads correctly outside Studio. On your published site those become `/content/posts/images/hero.jpg`, and the canvas previews them at that same address, so what you see while editing is what visitors get.

A **translated** collection keeps each language's pictures apart the same way. A collection sourced from `content/posts/{locale}` publishes each locale's folder separately, so a French post's `./images/hero.jpg` is `/content/posts/fr/images/hero.jpg` and its English translation's is `/content/posts/en/images/hero.jpg`: two different pictures at two different addresses, which is usually the point.

:::doc-note
Some hosts cap the size of a single upload. When yours does, Studio refuses an oversized file before sending it and says what the limit is, so a large video fails in a moment with a number rather than after a long wait.
:::

:::doc-note
Uploads never overwrite. If a file of the same name is already there, even in different capitals, the new one becomes `hero-1.jpg`, then `hero-2.jpg`, and so on. The original is left alone. A batch doesn't collide with itself either. The only way to write over a file is **Replace** in the Media workspace, which you ask for by name.
:::

## Open a media file

Click a thumbnail in the Site panel's **Media** section or an image in the Files panel, or choose **Open in viewer** (or double-click a tile) in the Media workspace, and it opens in a tab of its own in the **Media** workspace, the same as a page or a component and keyed by the same path. What that tab shows depends on the file: an image at full size, a video or audio file with playback controls, a font set as a specimen at five sizes, a PDF embedded. A format Studio has no viewer for says so plainly and notes that the file is still in the project and still builds.

Beside the file, the same three things the Media workspace's details pane shows:

- **What it is**: its kind, its pixel dimensions once the image has loaded, its size on disk, and when it was last modified. Anything Studio hasn't been told is left out rather than shown as a zero.
- **How to reference it**: the URL a document actually writes for this file, with a **Copy** button. This is worth having in front of you, because a file at `public/hero.jpg` is referenced `/hero.jpg`, a string that shares no part of its path, and writing the path instead is the commonest way an image goes missing from a page.
- **Used by**: every document that references it, with a count each. Click one to open it.

The keyboard moves to the file as it opens, and a screen reader reads its name.

The viewer is read-only. [Editing an image](#edit-an-image) is the **Image** editor beside it; renaming, duplicating, replacing and deleting a file are in the Media workspace's details pane; revealing one belongs to the Files panel, where you already do it for everything else.

The Media workspace shows no tab strip, so the viewer's context bar starts with **Back to Media**. Press it, or :kbd[Esc], to close the viewer and return to the library, with the keyboard back on the tile you opened; :kbd[⌘W] does the same. Opening another file replaces the viewer, so the library always has one viewer beside it.

:::doc-tip
This is the fastest way to check what an [imported site](/docs/studio/projects/create) actually brought in. Open the Media workspace and click through the grid (or open `public/assets/images/` in the Files panel): you'll see the real dimensions of every asset the crawl downloaded, and which of your new pages uses each one.
:::

## Edit an image

An image you can edit offers a second editor next to **Media** in the pane's **Editor** control: **Image**. Choose it there, or choose **Edit image** in the Media workspace, or run **Edit Image…** from the command palette (:kbd[⌘K], then `>`).

![The Image editor: a photo with crop handles around it, and the orientation, size, quality and tone controls beside it](https://jxsuite.com/content/docs/images/image-editor.png)

:::doc-warning
Saving overwrites the file and keeps no backup. There is no undo after a save, so source control is how you get the original back, except for a file in an external store. The editor says this beside the **Save** button, with the file's path.
:::

Everything you do is a pending edit until you save, shown over the real picture:

- **Crop**: drag any of the eight handles around the picture to resize the crop, and drag inside it to move it. From the keyboard they are one tab stop: the arrow keys move whichever is focused by a pixel, :kbd[⇧] with an arrow moves it by ten, and :kbd[Home] and :kbd[End] step between them. Each move is announced to a screen reader.
- **Ratio**: hold the crop to **Original**, square, 4:3, 3:2, 16:9 or either way up, or leave it **Free**. Choosing one reshapes the crop to the largest of that shape that fits the picture, and the handles keep to it until you choose **Free**. Rotating swaps it with the picture, so 16:9 becomes 9:16.
- **Orientation**: rotate left or right by a quarter turn, and flip either way. A handle is named for where you see it, so after a rotation the top handle still trims what is at the top.
- **Width**: type a smaller width, and the height follows. You can only reduce, because enlarging adds no detail and makes every copy the build derives larger. **Fit for web** proposes the largest of your project's `images.widths` (or the build's defaults, if it declares none) that is below the width of the crop.
- **Quality**: for a JPEG or WebP only, since a PNG is lossless. The only way to see what a quality setting costs is to encode with it, so Studio tells you the size after the save rather than guessing before it.
- **Tone**: brightness, contrast and saturation, where 100 changes nothing.

**Undo** and **Redo** (and :kbd[⌘Z]) step through the edit one gesture at a time, so a whole drag is one step. **Reset** returns to the picture as it is on disk.

:kbd[⌘S] and the **Save** button both write the file. The toast names the size written and the size it replaced. With nothing changed, **Save** is disabled and nothing is written; a half turn with both flips counts as nothing, since it is the same picture. A number field you leave empty goes back to its value. Every page, thumbnail and open canvas that uses the file shows the new picture straight away, with nothing to re-link.

A pending edit belongs to the tab, so you can leave the editor and come back to it. Closing the tab asks first, as it does for any unsaved work, and if the save you choose there cannot write, the tab stays open and says why. **Replace** on a file with a pending edit asks you to save or discard the edit first.

### Which images can be edited

PNG, JPEG and WebP files can be edited, and these cannot, so **Image** is not offered for them:

| File                    | Why not                                                        |
| ----------------------- | -------------------------------------------------------------- |
| GIF                     | The browser cannot write one, and an edit would keep one frame |
| AVIF, BMP               | The browser cannot write one                                   |
| SVG                     | A vector document rather than a picture: edit it in **Code**   |
| ICO                     | Several images at different sizes rather than one              |
| An animated PNG or WebP | An edit would keep only the first frame                        |
| Past 48 megapixels      | An edit holds the picture in memory twice while it saves       |

The last two are decided from the file itself, so Studio reads it first: if you go straight to **Edit image** on one, it returns you to the viewer and says why.

### What a save changes besides the picture

A save writes pixels and the picture's [alt text and tags](#alt-text-and-tags), and nothing else, so anything else the file carried is gone:

- **Orientation**: a photo recorded sideways with a rotation tag has that rotation applied to its pixels and the tag dropped. It looks the same, but its stored width and height swap.
- **Color profile and bit depth**: a wide-gamut image is converted to the browser's color space, and sixteen bits per channel become eight.
- **File size**: the browser writes full-color PNG, so a flat graphic that an optimizer stored with a palette can grow, sometimes several times over. Studio saves it anyway and says the file grew.

With no edit pending, the editor picks up a change to the file. With one pending, it does not notice another program changing the file: saving writes over that change from the copy the editor read.

## What Studio knows about a file

A tile in the Media workspace and a row in the media picker carry a one-line caption as soon as Studio knows the numbers: `1200 × 800 · 84 KB`. Both halves are read from work already done, so a caption never costs a second download: the size comes from the directory listing that built the list, and the pixel dimensions from the thumbnail once the browser has decoded it. An SVG is the exception: a browser draws a vector with no declared size at a default box (150 × 150), which says nothing about the file, so Studio reads the SVG's own `width`, `height` and `viewBox` instead.

A fact Studio doesn't have is left out of that line rather than filled in with a placeholder. A file whose size the listing didn't report shows only its dimensions; an image whose thumbnail hasn't loaded yet shows only its size. `0 × 0` is something a real file can nearly be, so it is never used to mean "we didn't find out".

## Deleting media

Deleting a picture is the one media gesture that can break pages you aren't looking at, so the confirmation says what it breaks **before** you press Delete. The count is resolved while the dialog is being built, never filled in after you've already answered it.

The dialog states how many references, in how many files, stop resolving, and that those files themselves stay on disk with their references left dangling. When nothing points at the file, it says so in its own words: _nothing else in this project refers to it_.

:::doc-warning
A count Studio could not produce is reported as **unknown**, never as zero. If the reference search fails, the dialog says the references could not be counted and that this may break more than it appears to. An unanswered question and an answer of "nothing" are different facts, and only one of them makes a delete safe. On a backend with no reference search at all, the dialog carries no count line rather than one implying a number it doesn't have.
:::

**Rename** is not a delete and doesn't read like one: its dialog states how many references will be **rewritten automatically**, because the rename repairs what the delete would break.

Studio finds those references wherever they are written. An image is referenced as a site URL (`/images/hero.jpg`), and the same file might be named by a page's `src`, by a component property you filled in on the canvas, by a content entry's front matter, or by the social card in your project settings. All of them count, and all of them are rewritten when the file moves. If the file leaves `public/`, the rewritten reference follows it, and Studio picks the form the published site will actually serve.

:::doc-note
A CSV collection is a data source Studio loads entries from, not a document it round-trips, so it is never rewritten wholesale. A reference in one is still repaired: Studio replaces that cell's text and leaves the rest of the file exactly as you wrote it. Where a reference genuinely cannot be updated (a file that will not parse), the rename reports a **warning** naming the file rather than a plain success. The same applies when you drag a file to a new folder.
:::

## What the build does to images

You only ever upload one copy of an image, at full quality. When your site is built for publishing, each image is optimized automatically: the build generates multiple sizes and a modern format (AVIF, with a JPEG fallback) and wires them up so every visitor's browser downloads the smallest version that looks sharp on their screen. There is nothing to configure in Studio. The pipeline is described in **[Site architecture](/docs/framework/site)**.

## Next

- **[The interface](/docs/studio/interface)**: the workspaces and how to move between them
- **[Publish](/docs/studio/publish)**: how the optimized site goes live
