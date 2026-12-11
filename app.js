const form = document.querySelector("#isbn-form");
const isbnInput = document.querySelector("#isbn-input");
const statusMessage = document.querySelector("#status-message");
const scanButton = document.querySelector("#scan-button");
const scannerPanel = document.querySelector("#scanner");
const scannerVideo = document.querySelector("#scanner-video");
const stopScanButton = document.querySelector("#stop-scan");
const resultSection = document.querySelector("#book-result");
const resultContent = document.querySelector("#result-content");
const saveBookButton = document.querySelector("#save-book");
const savedBookMessage = document.querySelector("#saved-book-message");
const shareLibraryButton = document.querySelector("#share-library");
const libraryCsvFile = document.querySelector("#library-csv-file");
const libraryActionStatus = document.querySelector("#library-action-status");
const libraryGrid = document.querySelector("#library-grid");
const emptyLibrary = document.querySelector("#empty-library");
const libraryCount = document.querySelector("#library-count");
const headerCount = document.querySelector("#header-count");
const STORAGE_KEY = "book-nook-library";

let scannerControls = null;
let scanAttempt = 0;
let pageScrollState = null;
let currentBook = null;
let books = loadBooks();

form.addEventListener("submit", (event) => {
  event.preventDefault();
  lookupBook(isbnInput.value);
});

scanButton.addEventListener("click", startScanner);
stopScanButton.addEventListener("click", () => stopScanner(true));
document.addEventListener("keydown", handleScannerKeydown);
saveBookButton.addEventListener("click", saveCurrentBook);
shareLibraryButton.addEventListener("click", shareLibraryCsv);
libraryCsvFile.addEventListener("change", importLibraryCsv);

libraryGrid.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-isbn]");
  if (!button) return;

  books = books.filter((book) => normalizeIsbn(book.isbn) !== normalizeIsbn(button.dataset.removeIsbn));
  if (persistBooks()) {
    renderLibrary();
    if (currentBook && normalizeIsbn(currentBook.isbn) === normalizeIsbn(button.dataset.removeIsbn)) updateSaveButton();
    setStatus("Removed from your library.", "success");
  }
});

renderLibrary();

function normalizeIsbn(value) {
  return value.trim().replace(/[\s-]/g, "").toUpperCase();
}

function isValidIsbn(value) {
  const isbn = normalizeIsbn(value);

  if (/^\d{13}$/.test(isbn)) {
    let sum = 0;
    for (let index = 0; index < 12; index += 1) {
      sum += Number(isbn[index]) * (index % 2 === 0 ? 1 : 3);
    }
    return (10 - (sum % 10)) % 10 === Number(isbn[12]);
  }

  if (/^\d{9}[\dX]$/.test(isbn)) {
    let sum = 0;
    for (let index = 0; index < 10; index += 1) {
      const digit = isbn[index] === "X" ? 10 : Number(isbn[index]);
      sum += digit * (10 - index);
    }
    return sum % 11 === 0;
  }

  return false;
}

async function lookupBook(value) {
  const isbn = normalizeIsbn(value);
  if (!isValidIsbn(isbn)) {
    setStatus("Enter a valid ISBN-10 or ISBN-13 to look up a book.", "error");
    isbnInput.focus();
    return;
  }

  isbnInput.value = isbn;
  setStatus("Looking through the catalogs…");
  setBusy(true);
  stopScanner();
  resultSection.hidden = true;

  const googleUrl = `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(isbn)}&maxResults=1`;
  let openLibraryBook = null;
  let openLibraryError = null;
  try {
    openLibraryBook = await fetchOpenLibraryBook(isbn);
  } catch (error) {
    openLibraryError = error;
  }

  let googleVolume = null;
  let googleLegacyError = null;
  let googleError = null;
  const shouldCheckGoogle = !openLibraryBook
    || !openLibraryBook.subject?.length
    || !hasClassifiableGenre(null, openLibraryBook);
  if (shouldCheckGoogle) {
    try {
      googleVolume = await fetchGoogleBooksLegacy(isbn);
    } catch (error) {
      googleLegacyError = error;
    }

    if (!googleVolume || !hasClassifiableGenre(googleVolume, openLibraryBook)) {
      try {
        const googleData = await fetchJson(googleUrl);
        const apiVolume = googleData?.items?.[0]?.volumeInfo || null;
        googleVolume = mergeGoogleVolumes(googleVolume, apiVolume);
      } catch (error) {
        googleError = error;
      }
    }
  }

  setBusy(false);

  if (!googleVolume && !openLibraryBook) {
    const allUnavailable = openLibraryError && googleLegacyError && googleError;
    setStatus(
      allUnavailable
        ? "The book catalogs could not be reached. Check your connection and try again."
        : googleLegacyError && googleError
          ? "Open Library did not find that ISBN and Google Books could not be reached. Check the number and try again."
          : "No book was found for that ISBN. Check the number and try again.",
      "error"
    );
    return;
  }

  currentBook = createBook(isbn, googleVolume, openLibraryBook);
  renderBookResult(currentBook);
  resultSection.hidden = false;
  const alreadySaved = isBookSaved(currentBook.isbn);
  updateSaveButton(alreadySaved);
  setStatus(alreadySaved ? "This book is already in your library." : "Book details found.", "success");
  resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Catalog request failed (${response.status}).`);
  return response.json();
}

function fetchGoogleBooksLegacy(isbn) {
  return new Promise((resolve, reject) => {
    const callbackName = `bookNookGoogleBooks_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    const url = new URL("https://www.google.com/books/feeds/volumes");
    url.searchParams.set("q", `isbn:${isbn}`);
    url.searchParams.set("max-results", "1");
    url.searchParams.set("alt", "json-in-script");
    url.searchParams.set("callback", callbackName);

    let settled = false;
    const timeout = window.setTimeout(() => {
      finish(new Error("Google Books legacy lookup timed out."));
    }, 10000);

    function finish(error, data) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      script.remove();
      delete window[callbackName];
      if (error) reject(error);
      else resolve(data);
    }

    window[callbackName] = (data) => {
      const entry = data?.feed?.entry;
      const volume = googleBooksLegacyVolume(Array.isArray(entry) ? entry[0] : entry);
      finish(null, volume);
    };
    script.onerror = () => finish(new Error("Google Books legacy lookup failed."));
    script.async = true;
    script.src = url.href;
    document.head.append(script);
  });
}

function googleBooksLegacyVolume(entry) {
  if (!entry) return null;

  const thumbnailLink = (Array.isArray(entry.link) ? entry.link : [])
    .find((link) => typeof link?.rel === "string" && link.rel.endsWith("/thumbnail"));
  const thumbnail = secureImageUrl(thumbnailLink?.href || "");
  const pageFormat = googleBooksFeedValues(entry["dc$format"]).find((format) => /\d+\s*pages?/i.test(format)) || "";
  const pageCount = pageFormat.match(/\d+/)?.[0] || "";
  const imageLinks = thumbnail ? { thumbnail } : undefined;

  return {
    title: googleBooksFeedValues(entry["dc$title"] || entry.title)[0] || "",
    authors: googleBooksFeedValues(entry["dc$creator"]),
    publisher: googleBooksFeedValues(entry["dc$publisher"])[0] || "",
    publishedDate: googleBooksFeedValues(entry["dc$date"])[0] || "",
    pageCount,
    language: googleBooksFeedValues(entry["dc$language"])[0] || "",
    categories: googleBooksFeedValues(entry["dc$subject"]),
    description: googleBooksFeedValues(entry["dc$description"])[0] || "",
    imageLinks
  };
}

function hasClassifiableGenre(google, openLibrary) {
  const categories = [
    ...(Array.isArray(google?.categories) ? google.categories : []),
    ...(Array.isArray(openLibrary?.subject) ? openLibrary.subject : [])
  ];
  return classifyBook(categories, openLibrary?.genres).kind !== "Not available";
}

function mergeGoogleVolumes(primary, fallback) {
  if (!primary) return fallback;
  if (!fallback) return primary;

  return {
    ...fallback,
    ...primary,
    title: primary.title || fallback.title || "",
    authors: primary.authors?.length ? primary.authors : fallback.authors || [],
    publisher: primary.publisher || fallback.publisher || "",
    publishedDate: primary.publishedDate || fallback.publishedDate || "",
    pageCount: primary.pageCount || fallback.pageCount || "",
    language: primary.language || fallback.language || "",
    categories: primary.categories?.length ? primary.categories : fallback.categories || [],
    description: primary.description || fallback.description || "",
    imageLinks: { ...(fallback.imageLinks || {}), ...(primary.imageLinks || {}) }
  };
}

function googleBooksFeedValues(value) {
  const values = Array.isArray(value) ? value : value == null ? [] : [value];
  return values.map((item) => typeof item === "string" ? item : item?.$t || "").filter(Boolean);
}

async function fetchOpenLibraryBook(isbn) {
  const editionUrl = `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(isbn)}&format=json&jscmd=data`;
  const editionData = await fetchJson(editionUrl);
  const edition = editionData[`ISBN:${isbn}`];
  if (edition) {
    let editionGenres = [];
    let editionLanguage = "";
    const editionKey = typeof edition.key === "string" && edition.key.match(/^\/books\/([A-Z0-9]+)$/i)?.[1];
    if (editionKey) {
      try {
        const editionDetails = await fetchJson(`https://openlibrary.org/books/${editionKey}.json`);
        editionGenres = Array.isArray(editionDetails.genres) ? editionDetails.genres : [];
        editionLanguage = openLibraryLanguageCode(editionDetails.languages);
      } catch (error) {
        console.warn("Could not load Open Library edition genres or language; using its subject headings instead.", error);
      }
    }

    return {
      editionSpecific: true,
      title: edition.title || "",
      author_name: Array.isArray(edition.authors) ? edition.authors.map((author) => author.name).filter(Boolean) : [],
      publisher: Array.isArray(edition.publishers) ? edition.publishers.map((publisher) => publisher.name).filter(Boolean) : [],
      first_publish_year: edition.publish_date || "",
      language: editionLanguage || openLibraryLanguageCode(edition.languages),
      genres: editionGenres,
      subject: Array.isArray(edition.subjects) ? edition.subjects.map((subject) => subject.name).filter(Boolean) : [],
      number_of_pages_median: edition.number_of_pages || "",
      cover: edition.cover?.medium || edition.cover?.small || ""
    };
  }

  const searchUrl = `https://openlibrary.org/search.json?isbn=${encodeURIComponent(isbn)}&fields=title,author_name,first_publish_year,subject,isbn,cover_i,publisher,number_of_pages_median,language&limit=1`;
  const searchData = await fetchJson(searchUrl);
  return searchData?.docs?.[0] || null;
}

function createBook(isbn, google, openLibrary) {
  const categories = [
    ...(Array.isArray(google?.categories) ? google.categories : []),
    ...(Array.isArray(openLibrary?.subject) ? openLibrary.subject : [])
  ].filter((category) => typeof category === "string");
  const classification = classifyBook(categories, openLibrary?.genres);
  const openLibraryCover = secureImageUrl(openLibrary?.cover) || (openLibrary?.cover_i
    ? `https://covers.openlibrary.org/b/id/${openLibrary.cover_i}-M.jpg?default=false`
    : "");
  const googleCover = google?.imageLinks?.thumbnail || google?.imageLinks?.smallThumbnail || "";
  const editionSpecific = openLibrary?.editionSpecific;

  return {
    isbn,
    title: (editionSpecific ? openLibrary?.title || google?.title : google?.title || openLibrary?.title) || "Untitled book",
    authors: (editionSpecific ? openLibrary?.author_name : google?.authors) || openLibrary?.author_name || [],
    publisher: (editionSpecific ? firstItem(openLibrary?.publisher) : google?.publisher) || firstItem(openLibrary?.publisher) || "",
    published: (editionSpecific ? openLibrary?.first_publish_year : google?.publishedDate) || openLibrary?.first_publish_year?.toString() || "",
    pageCount: (editionSpecific ? openLibrary?.number_of_pages_median : google?.pageCount) || openLibrary?.number_of_pages_median || "",
    language: displayLanguage((editionSpecific ? openLibrary?.language : google?.language) || openLibrary?.language),
    description: google?.description || "",
    cover: (editionSpecific ? openLibraryCover || secureImageUrl(googleCover) : secureImageUrl(googleCover) || openLibraryCover),
    genres: classification.genres,
    categories: classification.categories,
    kind: classification.kind,
    subcategory: classification.subcategory
  };
}

function classifyBook(categories, editionGenres = []) {
  const uniqueCategories = [...new Set(categories.map((category) => category.trim()).filter(Boolean))];
  const sources = [...editionGenres, ...uniqueCategories]
    .filter((category) => typeof category === "string")
    .map((category) => category.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
  const genreRules = [
    { label: "Non-fiction", pattern: /\bnon[- ]?fiction\b/ },
    { label: "Fiction", pattern: /\bfiction\b|\bnovels?\b|\bnovela\b|\bromans, nouvelles\b/ },
    { label: "Historical", pattern: /\bhistorical\b|\bnovela historica\b/ },
    { label: "Science fiction", pattern: /\bscience fiction\b/ },
    { label: "Fantasy", pattern: /\bfantasy\b/ },
    { label: "Mystery", pattern: /\bmystery\b|\bdetective stories\b/ },
    { label: "Thriller", pattern: /\bthrillers?\b/ },
    { label: "Horror", pattern: /\bhorror\b/ },
    { label: "Romance", pattern: /\bromance\b/ },
    { label: "Adventure", pattern: /\badventure\b/ },
    { label: "Biography", pattern: /\bbiograph(?:y|ies)\b/ },
    { label: "Autobiography", pattern: /\bautobiograph(?:y|ies)\b/ },
    { label: "Memoir", pattern: /\bmemoirs?\b/ },
    { label: "Poetry", pattern: /\bpoetry\b/ },
    { label: "Drama", pattern: /\bdrama\b/ },
    { label: "Western", pattern: /\bwestern\b/ }
  ];
  const genres = genreRules
    .filter((rule) => sources.some((source) => rule.pattern.test(source)))
    .map((rule) => rule.label)
    .filter((genre) => genre !== "Fiction" || sources.some((source) => !/\bnon[- ]?fiction\b/.test(source) && /\bfiction\b|\bnovels?\b|\bnovela\b|\bromans, nouvelles\b/.test(source)));
  const joined = sources.join(" ");
  const fictionPattern = /\bfiction\b|\bnovels?\b|\bshort stories\b|\bpoetry\b|\bdrama\b|\bfantasy\b|\bscience fiction\b|\bromance\b|\bmystery\b|\bthrillers?\b|\bhorror\b|\bcomics?\b|\bgraphic novels?\b/;
  const nonfictionPattern = /\bnon[- ]fiction\b|\bbiograph(?:y|ies)\b|\bautobiograph(?:y|ies)\b|\bhistory\b|\bscience\b|\bphilosophy\b|\bpsychology\b|\bpolitics\b|\beconomics\b|\btravel\b|\brecipes?\b|\bcook(?:ing|books?)\b|\bself[- ]help\b|\bhealth\b|\bcomputers?\b|\breference\b|\btrue crime\b/;

  let kind = "Not available";
  const hasFiction = genres.includes("Fiction");
  const hasNonfiction = genres.includes("Non-fiction");
  if (hasFiction !== hasNonfiction) {
    kind = hasFiction ? "Fiction" : "Non-fiction";
  } else if (!hasFiction && !hasNonfiction) {
    const hasFictionClues = fictionPattern.test(joined);
    const hasNonfictionClues = nonfictionPattern.test(joined);
    if (hasFictionClues !== hasNonfictionClues) {
      kind = hasFictionClues ? "Fiction" : "Non-fiction";
    }
  }

  if (kind !== "Not available" && !genres.includes(kind)) genres.unshift(kind);
  const subcategory = genres.find((genre) => genre !== kind) || "";

  return { kind, subcategory, genres, categories: uniqueCategories.slice(0, 3) };
}

function secureImageUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "http:") url.protocol = "https:";
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function firstItem(value) {
  return Array.isArray(value) ? value[0] || "" : "";
}

function openLibraryLanguageCode(languages) {
  if (!Array.isArray(languages)) return "";
  const language = languages.find((item) => typeof item?.key === "string")?.key || "";
  return language.split("/").filter(Boolean).pop() || "";
}

function displayLanguage(value) {
  const language = (Array.isArray(value) ? value[0] : value)?.toString().trim() || "";
  const code = language.split("/").filter(Boolean).pop()?.toLowerCase() || "";
  if (!code) return "";
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
}

function renderBookResult(book) {
  resultContent.replaceChildren(createBookCard(book, false));
}

function createBookCard(book, compact) {
  const card = document.createElement("article");
  card.className = compact ? "library-item" : "book-card";

  const cover = document.createElement("div");
  cover.className = "book-cover";
  if (book.cover) {
    const image = document.createElement("img");
    image.src = book.cover;
    image.alt = `Cover of ${book.title}`;
    image.loading = "lazy";
    image.addEventListener("error", () => {
      cover.replaceChildren(createCoverPlaceholder(book.title));
    }, { once: true });
    cover.append(image);
  } else {
    cover.append(createCoverPlaceholder(book.title));
  }

  const info = document.createElement("div");
  info.className = "book-info";
  const title = document.createElement("h3");
  title.textContent = book.title;
  info.append(title);

  if (book.authors.length) {
    const authors = document.createElement("p");
    authors.className = "book-authors";
    authors.textContent = book.authors.join(", ");
    info.append(authors);
  }

  const genres = document.createElement("div");
  genres.className = "genre-row";
  const genreLabels = Array.isArray(book.genres)
    ? book.genres
    : classifyBook(book.categories || []).genres;
  if (genreLabels.length) {
    genreLabels.forEach((genre, index) => genres.append(createTag(genre, index > 0)));
  } else {
    genres.append(createTag("Not available", false));
  }
  info.append(genres);

  if (compact) {
    const removeButton = document.createElement("button");
    removeButton.className = "remove-book";
    removeButton.type = "button";
    removeButton.dataset.removeIsbn = book.isbn;
    removeButton.textContent = "Remove from library";
    info.append(removeButton);
  } else {
    const metadata = [book.publisher, book.published, book.pageCount ? `${book.pageCount} pages` : "", `ISBN ${book.isbn}`].filter(Boolean);
    const meta = document.createElement("p");
    meta.className = "book-meta";
    metadata.forEach((value) => {
      const item = document.createElement("span");
      item.textContent = value;
      meta.append(item);
    });
    info.append(meta);

    if (book.description) {
      const description = document.createElement("p");
      description.className = "book-description";
      description.textContent = book.description;
      info.append(description);
    }
  }

  card.append(cover, info);
  return card;
}

function createCoverPlaceholder(title) {
  const placeholder = document.createElement("span");
  placeholder.className = "book-cover-placeholder";
  placeholder.textContent = title;
  return placeholder;
}

function createTag(label, secondary) {
  const tag = document.createElement("span");
  tag.className = secondary ? "genre-tag secondary" : "genre-tag";
  tag.textContent = label;
  return tag;
}

function loadBooks() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) throw new Error("Saved library data is not a list.");
    return parsed.filter((book) => book && typeof book.isbn === "string" && typeof book.title === "string");
  } catch (error) {
    setStatus("Your saved library could not be read from this device.", "error");
    console.error("Could not read the saved library.", error);
    return [];
  }
}

function persistBooks() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(books));
    return true;
  } catch (error) {
    setStatus("Your library could not be saved on this device. Check available storage and browser settings.", "error");
    console.error("Could not save the library.", error);
    return false;
  }
}

function saveCurrentBook() {
  if (!currentBook) return;
  if (isBookSaved(currentBook.isbn)) {
    updateSaveButton(true);
    setStatus("This book is already in your library.", "success");
    return;
  }

  books = [...books, currentBook];
  if (persistBooks()) {
    renderLibrary();
    updateSaveButton();
    setStatus("Added to your library on this device.", "success");
  } else {
    books = books.filter((book) => book.isbn !== currentBook.isbn);
  }
}

function renderLibrary() {
  libraryGrid.replaceChildren(...books.map((book) => createBookCard(book, true)));
  const count = books.length.toString();
  libraryCount.textContent = count;
  headerCount.textContent = count;
  shareLibraryButton.disabled = books.length === 0;
  emptyLibrary.hidden = books.length > 0;
}

async function importLibraryCsv() {
  const file = libraryCsvFile.files?.[0];
  libraryCsvFile.value = "";
  if (!file) return;

  if (file.size > 5 * 1024 * 1024) {
    setLibraryActionStatus("CSV is too large. Choose a file under 5 MB.", "error");
    return;
  }

  let rows;
  try {
    rows = parseCsv(await file.text());
  } catch (error) {
    setLibraryActionStatus(error.message || "Could not read this CSV file.", "error");
    return;
  }

  const nonEmptyRows = rows.filter((row) => row.some((value) => value.trim()));
  if (!nonEmptyRows.length) {
    setLibraryActionStatus("This CSV file is empty.", "error");
    return;
  }

  const headers = nonEmptyRows[0].map(normalizeCsvHeader);
  const column = (...names) => headers.findIndex((header) => names.includes(header));
  const isbnColumn = column("isbn", "isbn10", "isbn13");
  const titleColumn = column("title", "booktitle", "name");
  if (isbnColumn === -1 || titleColumn === -1) {
    setLibraryActionStatus("CSV must include ISBN and Title columns.", "error");
    return;
  }

  const indexes = {
    authors: column("authors", "author"),
    language: column("language", "lang"),
    publisher: column("publisher"),
    published: column("published", "publicationdate", "year"),
    pageCount: column("pages", "pagecount"),
    genres: column("genres", "genre", "categories"),
    description: column("description", "summary")
  };
  const knownIsbns = new Set(books.map((book) => normalizeIsbn(book.isbn)));
  const importedBooks = [];
  let duplicates = 0;
  let invalid = 0;

  for (const row of nonEmptyRows.slice(1)) {
    const isbn = normalizeIsbn(row[isbnColumn] || "");
    const title = (row[titleColumn] || "").trim();
    if (!isValidIsbn(isbn) || !title) {
      invalid += 1;
      continue;
    }
    if (knownIsbns.has(isbn)) {
      duplicates += 1;
      continue;
    }

    const genres = splitCsvList(readCsvColumn(row, indexes.genres));
    const classification = classifyBook(genres);
    importedBooks.push({
      isbn,
      title,
      authors: splitCsvList(readCsvColumn(row, indexes.authors)),
      language: readCsvColumn(row, indexes.language),
      publisher: readCsvColumn(row, indexes.publisher),
      published: readCsvColumn(row, indexes.published),
      pageCount: readCsvColumn(row, indexes.pageCount),
      description: readCsvColumn(row, indexes.description),
      cover: openLibraryCoverUrl(isbn),
      categories: genres,
      genres: classification.genres,
      kind: classification.kind,
      subcategory: classification.subcategory
    });
    knownIsbns.add(isbn);
  }

  if (!importedBooks.length) {
    setLibraryActionStatus(importSummary(0, duplicates, invalid), invalid ? "error" : "");
    return;
  }

  const previousBooks = books;
  books = [...books, ...importedBooks];
  if (!persistBooks()) {
    books = previousBooks;
    return;
  }

  renderLibrary();
  if (currentBook && importedBooks.some((book) => book.isbn === normalizeIsbn(currentBook.isbn))) {
    updateSaveButton(true);
  }
  setLibraryActionStatus(importSummary(importedBooks.length, duplicates, invalid), invalid ? "error" : "success");
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  let quoteClosed = false;
  const input = text.replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (inQuotes) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        cell += character;
      }
      continue;
    }

    if (character === ",") {
      row.push(cell);
      cell = "";
      quoteClosed = false;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      quoteClosed = false;
    } else if (character === '"') {
      if (quoteClosed) throw new Error("CSV contains unexpected quote characters.");
      if (cell.trim()) throw new Error("CSV contains an invalid quoted field.");
      cell = "";
      inQuotes = true;
    } else {
      if (quoteClosed && character.trim()) throw new Error("CSV contains text after a quoted field.");
      if (!quoteClosed) cell += character;
    }
  }

  if (inQuotes) throw new Error("CSV contains an unterminated quoted field.");
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function normalizeCsvHeader(value) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function readCsvColumn(row, index) {
  return index < 0 ? "" : (row[index] || "").trim();
}

function splitCsvList(value) {
  return value.split(";").map((item) => item.trim()).filter(Boolean);
}

function openLibraryCoverUrl(isbn) {
  return `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(isbn)}-M.jpg?default=false`;
}

function importSummary(added, duplicates, invalid) {
  const parts = [];
  if (added) parts.push(`added ${added} ${added === 1 ? "book" : "books"}`);
  if (duplicates) parts.push(`skipped ${duplicates} duplicate${duplicates === 1 ? "" : "s"}`);
  if (invalid) parts.push(`skipped ${invalid} invalid row${invalid === 1 ? "" : "s"}`);
  return parts.length
    ? `${parts[0].charAt(0).toUpperCase()}${parts[0].slice(1)}${parts.length > 1 ? `; ${parts.slice(1).join("; ")}` : ""}.`
    : "No books were imported.";
}

function setLibraryActionStatus(message, kind = "") {
  libraryActionStatus.textContent = message;
  if (kind) libraryActionStatus.dataset.kind = kind;
  else delete libraryActionStatus.dataset.kind;
}

function isBookSaved(isbn) {
  const normalizedIsbn = normalizeIsbn(isbn);
  return books.some((book) => normalizeIsbn(book.isbn) === normalizedIsbn);
}

async function shareLibraryCsv() {
  if (!books.length) return;

  const fileName = `book-nook-library-${new Date().toISOString().slice(0, 10)}.csv`;
  const csv = buildLibraryCsv();
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });

  if (typeof File !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function") {
    const file = new File([blob], fileName, { type: "text/csv" });
    try {
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: "My Book Nook library",
          text: "Books from my Book Nook library."
        });
        setLibraryActionStatus("Choose an email app in the share menu and enter the recipient.", "success");
        return;
      }
    } catch (error) {
      if (error.name === "AbortError") {
        setLibraryActionStatus("Sharing canceled.");
        return;
      }
      console.error("Could not share the CSV file.", error);
    }
  }

  downloadCsv(blob, fileName);
  setLibraryActionStatus("CSV downloaded. Attach it in your email app to send it.", "success");
}

function buildLibraryCsv() {
  const headers = ["ISBN", "Title", "Authors", "Language", "Publisher", "Published", "Pages", "Genres", "Description"];
  const rows = books.map((book) => {
    const genres = Array.isArray(book.genres) && book.genres.length
      ? book.genres
      : [book.kind, book.subcategory].filter((genre, index, list) => genre && genre !== "Not available" && list.indexOf(genre) === index);
    return [
      book.isbn,
      book.title,
      Array.isArray(book.authors) ? book.authors.join("; ") : "",
      book.language,
      book.publisher,
      book.published,
      book.pageCount,
      genres.join("; "),
      book.description
    ];
  });
  const csvRows = [headers, ...rows].map((row) => row.map(escapeCsvValue).join(","));
  return `\uFEFF${csvRows.join("\r\n")}`;
}

function escapeCsvValue(value) {
  const text = value == null ? "" : String(value);
  const safeText = /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

function downloadCsv(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function updateSaveButton(showDuplicateNotice = false) {
  const alreadySaved = currentBook && isBookSaved(currentBook.isbn);
  saveBookButton.disabled = Boolean(alreadySaved);
  saveBookButton.innerHTML = alreadySaved
    ? "In my library <span aria-hidden=\"true\">✓</span>"
    : "Add to my library <span aria-hidden=\"true\">＋</span>";
  savedBookMessage.hidden = !(alreadySaved && showDuplicateNotice);
  savedBookMessage.textContent = alreadySaved && showDuplicateNotice
    ? "This book is already in your library."
    : "";
}

async function startScanner() {
  if (!window.isSecureContext && location.hostname !== "localhost") {
    setStatus("Camera access requires a secure connection. Open this site using its GitHub Pages HTTPS address.", "error");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("This browser does not support camera access. Type the ISBN instead.", "error");
    return;
  }
  if (!window.ZXingBrowser?.BrowserMultiFormatReader) {
    setStatus("The barcode scanner could not load. Check your connection or type the ISBN instead.", "error");
    return;
  }

  setStatus("Opening camera…");
  scannerPanel.hidden = false;
  lockPageScroll();
  stopScanButton.focus();
  scanButton.disabled = true;
  const attempt = ++scanAttempt;
  try {
    const reader = new ZXingBrowser.BrowserMultiFormatReader();
    const videoConstraints = {
      facingMode: { ideal: "environment" },
      width: { ideal: 1920 },
      height: { ideal: 1080 }
    };
    if (navigator.mediaDevices.getSupportedConstraints().focusMode) {
      videoConstraints.focusMode = { ideal: "continuous" };
    }
    const controls = await reader.decodeFromConstraints(
      { video: videoConstraints },
      scannerVideo,
      (result) => {
        if (!result || attempt !== scanAttempt) return;
        const scannedValue = result.getText();
        stopScanner();
        isbnInput.value = scannedValue;
        lookupBook(scannedValue);
      }
    );
    if (attempt !== scanAttempt) {
      controls.stop();
      return;
    }
    scannerControls = controls;
    setStatus("Camera ready. Center the barcode in the preview.");
  } catch (error) {
    if (attempt !== scanAttempt) return;
    stopScanner();
    setStatus("Could not open the camera. Allow camera access in your browser settings, or type the ISBN instead.", "error");
    console.error("Could not start the barcode scanner.", error);
  }
}

function lockPageScroll() {
  if (pageScrollState) return;
  pageScrollState = {
    scrollY: window.scrollY,
    bodyPosition: document.body.style.position,
    bodyTop: document.body.style.top,
    bodyLeft: document.body.style.left,
    bodyRight: document.body.style.right,
    bodyWidth: document.body.style.width,
    bodyOverflow: document.body.style.overflow,
    documentOverflow: document.documentElement.style.overflow,
    documentScrollBehavior: document.documentElement.style.scrollBehavior
  };
  document.documentElement.style.overflow = "hidden";
  document.body.style.position = "fixed";
  document.body.style.top = `-${pageScrollState.scrollY}px`;
  document.body.style.left = "0";
  document.body.style.right = "0";
  document.body.style.width = "100%";
  document.body.style.overflow = "hidden";
  document.body.classList.add("scanner-active");
}

function unlockPageScroll() {
  if (!pageScrollState) return;
  const { scrollY, documentScrollBehavior } = pageScrollState;
  document.documentElement.style.overflow = pageScrollState.documentOverflow;
  document.body.style.position = pageScrollState.bodyPosition;
  document.body.style.top = pageScrollState.bodyTop;
  document.body.style.left = pageScrollState.bodyLeft;
  document.body.style.right = pageScrollState.bodyRight;
  document.body.style.width = pageScrollState.bodyWidth;
  document.body.style.overflow = pageScrollState.bodyOverflow;
  document.body.classList.remove("scanner-active");
  pageScrollState = null;
  document.documentElement.style.scrollBehavior = "auto";
  window.scrollTo(0, scrollY);
  document.documentElement.style.scrollBehavior = documentScrollBehavior;
}

function handleScannerKeydown(event) {
  if (scannerPanel.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    stopScanner(true);
  } else if (event.key === "Tab") {
    event.preventDefault();
    stopScanButton.focus();
  }
}

function stopScanner(returnFocus = false) {
  scanAttempt += 1;
  if (scannerControls) {
    scannerControls.stop();
    scannerControls = null;
  }
  scannerPanel.hidden = true;
  scanButton.disabled = false;
  unlockPageScroll();
  if (returnFocus) scanButton.focus({ preventScroll: true });
}

function setBusy(isBusy) {
  isbnInput.disabled = isBusy;
  form.querySelector(".search-button").disabled = isBusy;
  scanButton.disabled = isBusy;
}

function setStatus(message, kind = "") {
  statusMessage.textContent = message;
  if (kind) statusMessage.dataset.kind = kind;
  else delete statusMessage.dataset.kind;
}
