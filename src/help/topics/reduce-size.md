---
title: Reducing file size
section: Convert
order: 4
keywords: compress, optimize, optimise, reduce file size, shrink, smaller, email, attachment too large, downsample, pictures, images, dpi, JPEG quality, unused objects, metadata
summary: Make a PDF smaller for email or upload: shrink oversized pictures, remove unused data and see the size before and after.
---
# Reducing file size

**Home › Reduce size** (or **Convert › Reduce file size**, or search *compress* in [[Ctrl+K]]) makes a smaller copy of the open PDF.

![Reduce file size](reduce-size.png "small")

Pick a setting and the dialog works out the new size straight away, so you can compare before you save.

| Setting | What it does | Use it for |
|---|---|---|
| **High quality** | Pictures and scans at up to 225 dpi, JPEG quality 85 | Printing |
| **Balanced** | Pictures and scans at up to 150 dpi, JPEG quality 75 | Email, upload, screen (recommended) |
| **Smallest file** | Pictures and scans at up to 96 dpi, JPEG quality 60 | On-screen viewing only |
| **Lossless** | Pictures untouched; only cleanup and repacking | Drawings and files that must not change |

Every setting also removes duplicate and unused objects, page thumbnails and other programs' private data, and packs everything into compressed streams. Tick **Also remove title, author and other metadata** to strip those too.

Pictures are only reduced to the size they are shown at on the page, so a logo shown small is shrunk, but nothing is ever made blurrier than the setting. Vector drawings and text stay sharp at any setting, and black-and-white scans (fax and CCITT/JBIG2 images) are left alone.

## Saving the result

- **Save as new file…** saves the smaller copy beside the original (named *… (smaller).pdf*). The open document is unchanged.
- **Use in this document** replaces the open document with the smaller copy. Press [[Ctrl+S]] to overwrite the file, or [[Ctrl+Z]] to get the original back.

If a file is already as small as the setting can make it, the dialog says so and there is nothing to save.

> **Signed files:** a smaller copy is a new file, so its digital signatures are no longer valid. For signed files only **Save as new file** is offered, so the signed original is kept.

## Many files at once

Use the `compress` step in a [batch recipe](#batch), for example `compress preset=balanced` (presets: `lossless`, `high`, `balanced`, `small`; add `removeMetadata=true` to strip metadata). The built-in recipe **Reduce file size (pictures to 150 dpi)** does this for a whole folder.
