---
title: Organizing pages
section: Pages
order: 1
keywords: organize pages, page grid, drag and drop, assemble, replace pages, page labels, roman numerals, side by side, insert pages, delete pages, rotate pages, reorder, move pages, duplicate, reverse, extract pages, split, merge, combine, blank page, page range, thumbnails, odd, even
context: tab:organize
summary: Insert, delete, rotate, reorder, extract, split and merge pages.
---
# Organizing pages

![The Organize tab](ribbon-organize.png "wide")

Most commands act on the pages **selected** in the Pages panel, or on the current page if none are selected. Select with [[Ctrl]]+click and [[Shift]]+click on thumbnails; see [Sidebar panels](#panels/pages).

## Organize pages view

**Organize › Organize pages** ([[Ctrl+Shift+P]]) shows the whole document as a grid of page thumbnails, filling the window. It is the quickest way to assemble a package:

- **Insert files by dragging.** Drag PDFs (or images) from File Explorer, or from your browser's downloads list, and let go between the pages where they belong. A blue bar shows exactly where they will go, and the status bar says "between pages 4 and 5". Several files go in the order you dragged them. The new pages come in selected, so [[Delete]] removes any you didn't want.
- **Reorder by dragging.** Drag a page, or a selection of pages, to a new gap.
- **Select** with click, [[Ctrl]]+click and [[Shift]]+click, or [[Ctrl+A]]. Arrow keys move around the grid.
- **Rotate or delete** with the buttons that appear when you point at a page, or with the toolbar at the top, which acts on the selection.
- **Size** changes the thumbnail size ([[Ctrl]]+wheel works too).
- Double-click a page, or press [[Enter]], to open it; **Done** or [[Esc]] goes back to the document.

![Organize pages: a PDF dragged in from Explorer, about to go between pages 4 and 5](organize-pages.png "wide")

Everything here can be undone with [[Ctrl+Z]].

### More in Organize pages

![Two documents side by side, page labels, a split marker and the + menu](organize-extras.png "wide")

- **+ between pages.** Point at a page and click the **+** on its left edge (or after the last page): **Insert blank page here**, **Insert files here…**, or **Split here**.
- **Split markers.** Each **Split here** draws a red dashed cut. **Split into N files** at the top saves the parts in one go. Click a marker's scissors to remove it.
- **Two documents side by side.** Click the two-column button in the toolbar and pick another open document, or **Open a file alongside…**. Drag pages from one to the other to copy them, landing exactly where the blue bar shows.
- **Drag pages out to a new document.** While you drag pages, a **Drop here: new document** box appears at the top. Drop on it and the pages become a new document in its own tab, shown alongside so you can keep adding to it. Save it from its tab.
- **Right-click a page** for insert before/after, rotate, extract, replace, page labels, split and delete.

## Replacing pages

**Organize › Replace** swaps the selected pages for pages from another file, in the same place: choose the file, then which of its pages to use (any number). It is one step to undo.

## Page labels

**Organize › Page labels** numbers pages the way the document does, for example `i, ii, iii` for front matter and `M-1, M-2…` for a section. Choose the pages (a continuous range), the style (1, 2, 3 / i, ii / I, II / a, b / A, B, or none), an optional prefix and the starting number. Pages after the range keep their own labels. Organize pages shows the label with the page number in brackets, such as **M-1 (3)**. Choose **Remove all labels** to go back to plain page numbers.

## Inserting pages

**From file** inserts all or some pages of other PDFs:

1. Click **Organize › From file** and pick one or more files.
2. **Pages:** `all`, or a range such as `1-3, 8`.
3. **Put them:** at the beginning, at the end, before page…, or after page…, and the page number.

![Where inserted pages go](d-insert.svg "plain")

You can also drag PDF files from File Explorer between pages in [Organize pages](#organize/organize-pages-view), or onto the Pages panel between the thumbnails.

**Blank page** adds an empty page after the current one. **Duplicate** copies the selected pages.

## Rearranging

- Drag thumbnails up or down to move pages.
- **Rotate left** [[Ctrl+[]] and **Rotate right** [[Ctrl+]]] turn the selected pages 90°.
- **Reverse order** flips the whole document, useful for scans fed in backwards.
- **Delete** (or [[Delete]] in the Pages panel) removes the selected pages.
- **Select all** selects every page.

## Extracting and splitting

- **Extract** copies pages to a new tab. Type a range such as `1-3, 7, 10-`, `odd` or `even`.
- **Split** saves the document as several files: every N pages, by page ranges (separate files with `|`, for example `1-3 | 4-8 | 9-`), or one file per top-level bookmark.

## Merging

**Merge files** ([[Ctrl+Shift+M]]) combines several PDFs into a new document, in the order you choose, with a bookmark for each file.

## Page ranges

Wherever {{app}} asks for pages you can type:

| You type | Pages |
|---|---|
| `5` | page 5 |
| `1-3, 7` | 1, 2, 3 and 7 |
| `10-` | 10 to the end |
| `odd` / `even` | every odd or even page |
| `all` | every page |
