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

  // Landing page — pre-prompt
  preprompt_intro: string;
  find_bikes_btn: string;
  locating_status: string;
  still_locating_status: string;

  // Landing page — in-app browser warning
  inapp_warning: string;
  inapp_instructions: string;

  // Landing page — specific error messages
  err_permission_denied: string;
  err_timeout: string;
  err_position_unavailable: string;
  err_try_again: string;
  err_fallback_intro: string;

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

  preprompt_intro: "Closest Bike is designed to be as simple and quick as possible on any phone. This is the only permission we will ever ask for. No GDPR popup (because we don't track you), no other requests. Just load the site and find the closest bike really fast.",
  find_bikes_btn: "Find Bikes Near Me",
  locating_status: "Locating\u2026",
  still_locating_status: "Still locating\u2026",

  inapp_warning: "For best results, open this page in Safari or Chrome.",
  inapp_instructions: "Tap the \u2026 or share menu and choose \"Open in Browser\" or \"Open in Safari/Chrome.\"",

  err_permission_denied: "Location access was denied. You can fix this in your browser settings.",
  err_timeout: "Location took too long. Tap to try again.",
  err_position_unavailable: "Your device couldn't determine location. Check that Location Services are enabled in your phone's settings.",
  err_try_again: "Try Again",
  err_fallback_intro: "In the meantime, here are famous cross streets in cities around the world:",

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

  preprompt_intro: "Bici Cercana esta disenada para ser lo mas simple y rapida posible en cualquier telefono. Este es el unico permiso que pediremos. Sin popup de GDPR (porque no te rastreamos), sin otras solicitudes. Solo carga el sitio y encuentra la bici mas cercana muy rapido.",
  find_bikes_btn: "Buscar Bicis Cerca",
  locating_status: "Localizando\u2026",
  still_locating_status: "Aun localizando\u2026",

  inapp_warning: "Para mejores resultados, abre esta pagina en Safari o Chrome.",
  inapp_instructions: "Toca el menu \u2026 o compartir y elige \"Abrir en el navegador\" o \"Abrir en Safari/Chrome.\"",

  err_permission_denied: "El acceso a la ubicacion fue denegado. Puedes corregirlo en la configuracion de tu navegador.",
  err_timeout: "La ubicacion tardo demasiado. Toca para intentar de nuevo.",
  err_position_unavailable: "Tu dispositivo no pudo determinar la ubicacion. Verifica que los Servicios de Ubicacion esten activados en la configuracion de tu telefono.",
  err_try_again: "Intentar de nuevo",
  err_fallback_intro: "Mientras tanto, aqui hay cruces famosos en ciudades del mundo:",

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

  preprompt_intro: "Velo le Plus Proche est concu pour etre aussi simple et rapide que possible sur n'importe quel telephone. C'est la seule permission que nous demanderons. Pas de popup RGPD (parce que nous ne vous suivons pas), pas d'autres demandes. Chargez le site et trouvez le velo le plus proche tres vite.",
  find_bikes_btn: "Trouver des Velos",
  locating_status: "Localisation\u2026",
  still_locating_status: "Toujours en cours\u2026",

  inapp_warning: "Pour de meilleurs resultats, ouvrez cette page dans Safari ou Chrome.",
  inapp_instructions: "Appuyez sur le menu \u2026 ou partager et choisissez \"Ouvrir dans le navigateur\" ou \"Ouvrir dans Safari/Chrome.\"",

  err_permission_denied: "L'acces a la position a ete refuse. Vous pouvez corriger cela dans les parametres de votre navigateur.",
  err_timeout: "La localisation a pris trop de temps. Appuyez pour reessayer.",
  err_position_unavailable: "Votre appareil n'a pas pu determiner la position. Verifiez que les Services de localisation sont actives dans les parametres de votre telephone.",
  err_try_again: "Reessayer",
  err_fallback_intro: "En attendant, voici des carrefours celebres dans des villes du monde :",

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

  preprompt_intro: "Nachstes Fahrrad ist darauf ausgelegt, auf jedem Telefon so einfach und schnell wie moglich zu sein. Dies ist die einzige Berechtigung, die wir jemals anfordern. Kein DSGVO-Popup (weil wir Sie nicht verfolgen), keine anderen Anfragen. Laden Sie die Seite und finden Sie das nachste Fahrrad blitzschnell.",
  find_bikes_btn: "Rader in der Nahe finden",
  locating_status: "Lokalisierung\u2026",
  still_locating_status: "Suche noch\u2026",

  inapp_warning: "Fur beste Ergebnisse offnen Sie diese Seite in Safari oder Chrome.",
  inapp_instructions: "Tippen Sie auf das \u2026 oder Teilen-Menu und wahlen Sie \"Im Browser offnen\" oder \"In Safari/Chrome offnen.\"",

  err_permission_denied: "Der Standortzugriff wurde verweigert. Sie konnen dies in Ihren Browser-Einstellungen andern.",
  err_timeout: "Die Standortbestimmung hat zu lange gedauert. Tippen Sie, um es erneut zu versuchen.",
  err_position_unavailable: "Ihr Gerat konnte den Standort nicht bestimmen. Prufen Sie, ob die Ortungsdienste in den Einstellungen Ihres Telefons aktiviert sind.",
  err_try_again: "Erneut versuchen",
  err_fallback_intro: "In der Zwischenzeit finden Sie hier beruhmte Kreuzungen in Stadten auf der ganzen Welt:",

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

  preprompt_intro: "Dichtstbijzijnde Fiets is ontworpen om zo eenvoudig en snel mogelijk te zijn op elke telefoon. Dit is de enige toestemming die we ooit vragen. Geen GDPR-popup (omdat we je niet volgen), geen andere verzoeken. Laad de site en vind de dichtstbijzijnde fiets supersnel.",
  find_bikes_btn: "Zoek Fietsen in de Buurt",
  locating_status: "Lokaliseren\u2026",
  still_locating_status: "Nog aan het zoeken\u2026",

  inapp_warning: "Voor de beste resultaten, open deze pagina in Safari of Chrome.",
  inapp_instructions: "Tik op het \u2026 of deelmenu en kies \"Openen in browser\" of \"Openen in Safari/Chrome.\"",

  err_permission_denied: "Locatietoegang is geweigerd. U kunt dit wijzigen in uw browserinstellingen.",
  err_timeout: "Locatiebepaling duurde te lang. Tik om opnieuw te proberen.",
  err_position_unavailable: "Uw apparaat kon de locatie niet bepalen. Controleer of Locatieservices zijn ingeschakeld in de instellingen van uw telefoon.",
  err_try_again: "Opnieuw proberen",
  err_fallback_intro: "In de tussentijd zijn hier beroemde kruispunten in steden over de hele wereld:",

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

  preprompt_intro: "Narmaste Cykel ar designad for att vara sa enkel och snabb som mojligt pa vilken telefon som helst. Detta ar det enda tillstandet vi nagonsin ber om. Ingen GDPR-popup (for vi sparar dig inte), inga andra forfragninar. Ladda sidan och hitta narmaste cykel supersnabbt.",
  find_bikes_btn: "Hitta Cyklar Nara Mig",
  locating_status: "Lokaliserar\u2026",
  still_locating_status: "Soker fortfarande\u2026",

  inapp_warning: "For basta resultat, oppna denna sida i Safari eller Chrome.",
  inapp_instructions: "Tryck pa \u2026 eller delamenyn och valj \"Oppna i webblasare\" eller \"Oppna i Safari/Chrome.\"",

  err_permission_denied: "Platsatkomst nekades. Du kan andra detta i webblasarens installningar.",
  err_timeout: "Platsen tog for lang tid. Tryck for att forsoka igen.",
  err_position_unavailable: "Din enhet kunde inte bestamma positionen. Kontrollera att Platstjanster ar aktiverade i telefonens installningar.",
  err_try_again: "Forsok igen",
  err_fallback_intro: "Under tiden, har ar beroemda korsningar i stader runt varlden:",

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

  preprompt_intro: "Naermeste Sykkel er designet for a vaere sa enkel og rask som mulig pa enhver telefon. Dette er den eneste tillatelsen vi noensinne vil be om. Ingen GDPR-popup (fordi vi ikke sporer deg), ingen andre foresporsel. Bare last inn siden og finn naermeste sykkel superraskt.",
  find_bikes_btn: "Finn Sykler Naer Meg",
  locating_status: "Lokaliserer\u2026",
  still_locating_status: "Soker fortsatt\u2026",

  inapp_warning: "For best resultat, apne denne siden i Safari eller Chrome.",
  inapp_instructions: "Trykk pa \u2026 eller delemenyen og velg \"Apne i nettleser\" eller \"Apne i Safari/Chrome.\"",

  err_permission_denied: "Tilgang til posisjon ble avslatt. Du kan endre dette i nettleserens innstillinger.",
  err_timeout: "Posisjonen tok for lang tid. Trykk for a prove igjen.",
  err_position_unavailable: "Enheten din kunne ikke bestemme posisjonen. Sjekk at Stedstjenester er aktivert i telefonens innstillinger.",
  err_try_again: "Prov igjen",
  err_fallback_intro: "I mellomtiden, her er beroemte veikryss i byer rundt i verden:",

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
