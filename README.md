# Book Nook

A mobile-friendly personal book library that looks up ISBN-10 and ISBN-13 barcodes, classifies books using catalog subjects, and saves a shelf on the current device.

## Run locally

Open `index.html` in a browser to try ISBN entry. Camera scanning requires a secure context; use the HTTPS GitHub Pages site or a local web server such as `python -m http.server 8000`.

## Publish with GitHub Pages

1. Push the `main` branch to GitHub.
2. In the repository, open **Settings → Pages** and set the build source to **GitHub Actions**.
3. The included workflow deploys the site on every push to `main`. Open the URL shown in the workflow run or Pages settings.

GitHub Pages is free for public repositories. This site has no paid hosting or backend requirements.

## Notes

- Camera scanning uses the open-source ZXing browser library from a CDN. If it cannot load, ISBNs can still be entered manually.
- ISBN lookups prefer the exact edition record from Open Library before using broader search results or Google Books. Google Books metadata uses its legacy JSONP feed first, then checks its current API when the feed has no result or the catalogs lack recognizable genre clues. The app uses the edition's `genres` field when present and extracts recognized genre labels from subject headings; these catalog fields are incomplete and are not a universal genre taxonomy.
- **Share as CSV** sends a CSV file to the phone's share sheet when supported, so it can be opened in an email app and addressed there. Browsers without file sharing download the CSV for manual attachment. The export includes ISBN, title, authors, language, publisher, publication date, page count, genres, and description.
- **Import CSV** merges rows with ISBN and Title columns into the current device's library. It accepts the CSV exported by Book Nook, validates ISBNs, skips duplicates, and reports invalid rows. It also requests each imported book's cover from Open Library by ISBN; if no cover exists, the app shows a placeholder.
- Saved books stay in this browser's local storage and are not synced to other devices. ISBN lookups are sent to the catalog APIs. Camera video is processed in the browser and is not uploaded by this site.
