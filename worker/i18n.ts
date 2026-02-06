/**
 * Internationalization support for user-facing pages.
 *
 * Locale is resolved from:
 *   1. ?lang= query parameter (explicit override)
 *   2. Accept-Language request header
 *   3. Fallback to "en"
 *
 * en-US uses imperial units (feet/miles). All other locales use metric (m/km).
 */

export type Locale = "en" | "en-US" | "es" | "fr" | "de" | "nl" | "sv" | "no";

export const SUPPORTED_LOCALES: readonly Locale[] = [
  "en", "en-US", "es", "fr", "de", "nl", "sv", "no",
] as const;

/** Display labels for the language switcher dropdown. */
export const LOCALE_LABELS: Record<Locale, string> = {
  "en": "English",
  "en-US": "English (US)",
  "es": "Espanol",
  "fr": "Francais",
  "de": "Deutsch",
  "nl": "Nederlands",
  "sv": "Svenska",
  "no": "Norsk",
};

export interface Translations {
  // Landing page
  title: string;
  requesting_location: string;
  geolocation_unsupported: string;
  location_denied: string;
  lat_label: string;
  lon_label: string;
  search: string;

  // Nearby page
  nearby_title: string;
  results_near: string;
  no_stations: string;
  refresh: string;
  locating: string;
  no_geolocation: string;
  location_denied_btn: string;
  back: string;

  // Table headers
  th_num: string;
  th_name: string;
  th_system: string;
  th_type: string;
  th_distance: string;
  th_bikes: string;
  th_docks: string;

  // Error page
  error_title: string;

  // Language switcher
  language: string;

  // Breadcrumb navigation
  navigate: string;
  start: string;
  station: string;
  clear_crumbs: string;
  close: string;
  waiting_gps: string;
}

const en: Translations = {
  title: "Closest Bike",
  requesting_location: "Requesting your location\u2026",
  geolocation_unsupported: "Geolocation is not supported by your browser.",
  location_denied: "Location access denied. Enter coordinates manually:",
  lat_label: "Lat",
  lon_label: "Lon",
  search: "Search",

  nearby_title: "Nearby Bikes",
  results_near: "results near",
  no_stations: "No stations found nearby.",
  refresh: "Refresh",
  locating: "Locating\u2026",
  no_geolocation: "No geolocation",
  location_denied_btn: "Location denied",
  back: "Back",

  th_num: "#",
  th_name: "Name",
  th_system: "System",
  th_type: "Type",
  th_distance: "Distance",
  th_bikes: "Bikes",
  th_docks: "Docks",

  error_title: "Error",

  language: "Language",

  navigate: "Navigate",
  start: "Start",
  station: "Station",
  clear_crumbs: "Clear crumbs",
  close: "Close",
  waiting_gps: "Waiting for GPS\u2026",
};

const enUS: Translations = { ...en };

const es: Translations = {
  title: "Bici Cercana",
  requesting_location: "Solicitando tu ubicacion\u2026",
  geolocation_unsupported: "Tu navegador no soporta geolocalizacion.",
  location_denied: "Acceso a ubicacion denegado. Introduce coordenadas manualmente:",
  lat_label: "Lat",
  lon_label: "Lon",
  search: "Buscar",

  nearby_title: "Bicis Cercanas",
  results_near: "resultados cerca de",
  no_stations: "No se encontraron estaciones cercanas.",
  refresh: "Actualizar",
  locating: "Localizando\u2026",
  no_geolocation: "Sin geolocalizacion",
  location_denied_btn: "Ubicacion denegada",
  back: "Volver",

  th_num: "#",
  th_name: "Nombre",
  th_system: "Sistema",
  th_type: "Tipo",
  th_distance: "Distancia",
  th_bikes: "Bicis",
  th_docks: "Bases",

  error_title: "Error",

  language: "Idioma",

  navigate: "Navegar",
  start: "Inicio",
  station: "Estacion",
  clear_crumbs: "Borrar migas",
  close: "Cerrar",
  waiting_gps: "Esperando GPS\u2026",
};

const fr: Translations = {
  title: "Velo le Plus Proche",
  requesting_location: "Demande de votre position\u2026",
  geolocation_unsupported: "La geolocalisation n'est pas supportee par votre navigateur.",
  location_denied: "Acces a la position refuse. Entrez les coordonnees manuellement :",
  lat_label: "Lat",
  lon_label: "Lon",
  search: "Rechercher",

  nearby_title: "Velos a Proximite",
  results_near: "resultats pres de",
  no_stations: "Aucune station trouvee a proximite.",
  refresh: "Actualiser",
  locating: "Localisation\u2026",
  no_geolocation: "Pas de geolocalisation",
  location_denied_btn: "Position refusee",
  back: "Retour",

  th_num: "#",
  th_name: "Nom",
  th_system: "Systeme",
  th_type: "Type",
  th_distance: "Distance",
  th_bikes: "Velos",
  th_docks: "Bornes",

  error_title: "Erreur",

  language: "Langue",

  navigate: "Naviguer",
  start: "Depart",
  station: "Station",
  clear_crumbs: "Effacer les miettes",
  close: "Fermer",
  waiting_gps: "En attente du GPS\u2026",
};

const de: Translations = {
  title: "Nachstes Fahrrad",
  requesting_location: "Standort wird abgefragt\u2026",
  geolocation_unsupported: "Ihr Browser unterstutzt keine Geolokalisierung.",
  location_denied: "Standortzugriff verweigert. Koordinaten manuell eingeben:",
  lat_label: "Lat",
  lon_label: "Lon",
  search: "Suchen",

  nearby_title: "Fahrrader in der Nahe",
  results_near: "Ergebnisse in der Nahe von",
  no_stations: "Keine Stationen in der Nahe gefunden.",
  refresh: "Aktualisieren",
  locating: "Lokalisierung\u2026",
  no_geolocation: "Keine Geolokalisierung",
  location_denied_btn: "Standort verweigert",
  back: "Zuruck",

  th_num: "#",
  th_name: "Name",
  th_system: "System",
  th_type: "Typ",
  th_distance: "Entfernung",
  th_bikes: "Rader",
  th_docks: "Stationen",

  error_title: "Fehler",

  language: "Sprache",

  navigate: "Navigieren",
  start: "Start",
  station: "Station",
  clear_crumbs: "Krumen loschen",
  close: "Schliessen",
  waiting_gps: "Warte auf GPS\u2026",
};

const nl: Translations = {
  title: "Dichtstbijzijnde Fiets",
  requesting_location: "Locatie wordt opgevraagd\u2026",
  geolocation_unsupported: "Uw browser ondersteunt geen geolocatie.",
  location_denied: "Locatietoegang geweigerd. Voer coordinaten handmatig in:",
  lat_label: "Lat",
  lon_label: "Lon",
  search: "Zoeken",

  nearby_title: "Fietsen in de Buurt",
  results_near: "resultaten in de buurt van",
  no_stations: "Geen stations in de buurt gevonden.",
  refresh: "Vernieuwen",
  locating: "Lokaliseren\u2026",
  no_geolocation: "Geen geolocatie",
  location_denied_btn: "Locatie geweigerd",
  back: "Terug",

  th_num: "#",
  th_name: "Naam",
  th_system: "Systeem",
  th_type: "Type",
  th_distance: "Afstand",
  th_bikes: "Fietsen",
  th_docks: "Docks",

  error_title: "Fout",

  language: "Taal",

  navigate: "Navigeren",
  start: "Start",
  station: "Station",
  clear_crumbs: "Kruimels wissen",
  close: "Sluiten",
  waiting_gps: "Wachten op GPS\u2026",
};

const sv: Translations = {
  title: "Narmaste Cykel",
  requesting_location: "Hamtar din position\u2026",
  geolocation_unsupported: "Din webblasare stoder inte geopositionering.",
  location_denied: "Platsatkomst nekad. Ange koordinater manuellt:",
  lat_label: "Lat",
  lon_label: "Lon",
  search: "Sok",

  nearby_title: "Cyklar i Narheten",
  results_near: "resultat nara",
  no_stations: "Inga stationer hittades i narheten.",
  refresh: "Uppdatera",
  locating: "Lokaliserar\u2026",
  no_geolocation: "Ingen geopositionering",
  location_denied_btn: "Position nekad",
  back: "Tillbaka",

  th_num: "#",
  th_name: "Namn",
  th_system: "System",
  th_type: "Typ",
  th_distance: "Avstand",
  th_bikes: "Cyklar",
  th_docks: "Platser",

  error_title: "Fel",

  language: "Sprak",

  navigate: "Navigera",
  start: "Start",
  station: "Station",
  clear_crumbs: "Rensa smulor",
  close: "Stang",
  waiting_gps: "Vantar pa GPS\u2026",
};

const no: Translations = {
  title: "Naermeste Sykkel",
  requesting_location: "Henter posisjonen din\u2026",
  geolocation_unsupported: "Nettleseren din stotter ikke geolokalisering.",
  location_denied: "Tilgang til posisjon avslatt. Skriv inn koordinater manuelt:",
  lat_label: "Lat",
  lon_label: "Lon",
  search: "Sok",

  nearby_title: "Sykler i Naerheten",
  results_near: "resultater naer",
  no_stations: "Ingen stasjoner funnet i naerheten.",
  refresh: "Oppdater",
  locating: "Lokaliserer\u2026",
  no_geolocation: "Ingen geolokalisering",
  location_denied_btn: "Posisjon avslatt",
  back: "Tilbake",

  th_num: "#",
  th_name: "Navn",
  th_system: "System",
  th_type: "Type",
  th_distance: "Avstand",
  th_bikes: "Sykler",
  th_docks: "Plasser",

  error_title: "Feil",

  language: "Sprak",

  navigate: "Naviger",
  start: "Start",
  station: "Stasjon",
  clear_crumbs: "Slett smulene",
  close: "Lukk",
  waiting_gps: "Venter pa GPS\u2026",
};

const TRANSLATIONS: Record<Locale, Translations> = {
  "en": en,
  "en-US": enUS,
  "es": es,
  "fr": fr,
  "de": de,
  "nl": nl,
  "sv": sv,
  "no": no,
};

/**
 * Get the translation strings for a locale.
 */
export function t(locale: Locale): Translations {
  return TRANSLATIONS[locale];
}

/**
 * Whether a locale uses imperial units (feet/miles).
 */
export function useImperial(locale: Locale): boolean {
  return locale === "en-US";
}

/**
 * Resolve locale from request.
 *   1. ?lang= query parameter
 *   2. Accept-Language header
 *   3. Fallback to "en"
 */
export function resolveLocale(url: URL, request: Request): Locale {
  // 1. Explicit ?lang= param
  const langParam = url.searchParams.get("lang");
  if (langParam) {
    const match = matchLocale(langParam);
    if (match) return match;
  }

  // 2. Accept-Language header
  const acceptLang = request.headers.get("Accept-Language");
  if (acceptLang) {
    const parsed = parseAcceptLanguage(acceptLang);
    for (const tag of parsed) {
      const match = matchLocale(tag);
      if (match) return match;
    }
  }

  return "en";
}

/**
 * Match a language tag to a supported locale.
 * Tries exact match first, then base language.
 */
function matchLocale(tag: string): Locale | null {
  const normalized = tag.trim();

  // Exact match (case-insensitive but preserve structure)
  for (const locale of SUPPORTED_LOCALES) {
    if (locale.toLowerCase() === normalized.toLowerCase()) return locale;
  }

  // Base language match (e.g. "es-MX" → "es", "en-GB" → "en")
  const base = normalized.split("-")[0]!.toLowerCase();
  for (const locale of SUPPORTED_LOCALES) {
    if (locale.toLowerCase() === base) return locale;
  }

  return null;
}

/**
 * Parse the Accept-Language header into an ordered list of language tags.
 * e.g. "fr-CH, fr;q=0.9, en;q=0.8" → ["fr-CH", "fr", "en"]
 */
function parseAcceptLanguage(header: string): string[] {
  return header
    .split(",")
    .map((part) => {
      const [tag, ...rest] = part.trim().split(";");
      const qMatch = rest.join(";").match(/q\s*=\s*([\d.]+)/);
      const q = qMatch ? parseFloat(qMatch[1]!) : 1;
      return { tag: tag!.trim(), q };
    })
    .sort((a, b) => b.q - a.q)
    .map((x) => x.tag);
}

/**
 * Build HTML for the language switcher dropdown.
 * Preserves all existing query params and sets/replaces `lang`.
 */
export function languageSwitcherHtml(currentLocale: Locale, currentUrl: URL): string {
  // Build a clean base URL without the lang param for option values
  const baseParams = new URLSearchParams(currentUrl.searchParams);
  baseParams.delete("lang");
  const basePath = currentUrl.pathname;
  const baseQuery = baseParams.toString();
  const sep = baseQuery ? "?" + baseQuery + "&" : "?";

  const options = SUPPORTED_LOCALES.map((loc) => {
    const selected = loc === currentLocale ? " selected" : "";
    return `<option value="${loc}"${selected}>${LOCALE_LABELS[loc]}</option>`;
  }).join("");

  return `<div class="lang-switcher">
    <select id="lang-select" onchange="switchLang(this.value)" aria-label="Language">
      ${options}
    </select>
  </div>
  <script>
    function switchLang(locale) {
      var url = '${basePath}${sep}lang=' + encodeURIComponent(locale);
      window.location.href = url;
    }
  </script>`;
}
