/**
 * Geohash encoding, decoding, and neighbor computation.
 * Pure functions, no external dependencies.
 *
 * Geohash is a hierarchical spatial data structure that subdivides space into
 * buckets on a grid. Each character of precision roughly halves the cell size.
 *
 * Approximate cell dimensions:
 *   precision 1: ~5,000km × 5,000km
 *   precision 2: ~1,250km × 625km
 *   precision 3: ~156km × 156km
 *   precision 4: ~39km × 19.5km
 *   precision 5: ~4.9km × 4.9km
 *   precision 6: ~1.2km × 0.6km
 */

const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
const BASE32_INV: Record<string, number> = {};
for (let i = 0; i < BASE32.length; i++) {
  BASE32_INV[BASE32[i]!] = i;
}

/**
 * Encode a latitude/longitude pair into a geohash string.
 *
 * @param lat Latitude in degrees (-90 to 90)
 * @param lon Longitude in degrees (-180 to 180)
 * @param precision Number of characters (default 4)
 * @returns Geohash string of the given precision
 */
export function encodeGeohash(lat: number, lon: number, precision = 4): string {
  let minLat = -90;
  let maxLat = 90;
  let minLon = -180;
  let maxLon = 180;
  let hash = "";
  let isLon = true; // alternate between lon and lat bits
  let bits = 0;
  let charIdx = 0;

  while (hash.length < precision) {
    if (isLon) {
      const mid = (minLon + maxLon) / 2;
      if (lon >= mid) {
        charIdx = (charIdx << 1) | 1;
        minLon = mid;
      } else {
        charIdx = charIdx << 1;
        maxLon = mid;
      }
    } else {
      const mid = (minLat + maxLat) / 2;
      if (lat >= mid) {
        charIdx = (charIdx << 1) | 1;
        minLat = mid;
      } else {
        charIdx = charIdx << 1;
        maxLat = mid;
      }
    }
    isLon = !isLon;
    bits++;

    if (bits === 5) {
      hash += BASE32[charIdx]!;
      bits = 0;
      charIdx = 0;
    }
  }

  return hash;
}

/**
 * Decode a geohash string into its center point and bounding box.
 *
 * @param hash Geohash string
 * @returns Center lat/lon and bounding box
 */
export function decodeGeohash(hash: string): {
  lat: number;
  lon: number;
  bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number };
} {
  let minLat = -90;
  let maxLat = 90;
  let minLon = -180;
  let maxLon = 180;
  let isLon = true;

  for (const char of hash) {
    const val = BASE32_INV[char];
    if (val === undefined) {
      throw new Error(`Invalid geohash character: '${char}'`);
    }

    for (let bit = 4; bit >= 0; bit--) {
      const mask = 1 << bit;
      if (isLon) {
        const mid = (minLon + maxLon) / 2;
        if (val & mask) {
          minLon = mid;
        } else {
          maxLon = mid;
        }
      } else {
        const mid = (minLat + maxLat) / 2;
        if (val & mask) {
          minLat = mid;
        } else {
          maxLat = mid;
        }
      }
      isLon = !isLon;
    }
  }

  return {
    lat: (minLat + maxLat) / 2,
    lon: (minLon + maxLon) / 2,
    bbox: { minLat, maxLat, minLon, maxLon },
  };
}

/**
 * Get the 8 neighboring geohash cells (N, NE, E, SE, S, SW, W, NW).
 *
 * Uses a decode-nudge-encode approach: decode the geohash to its bounding box,
 * compute the cell dimensions, nudge the center in each direction, and re-encode.
 *
 * @param hash Geohash string
 * @returns Array of 8 neighbor geohash strings at the same precision
 */
export function geohashNeighbors(hash: string): string[] {
  const { lat, lon, bbox } = decodeGeohash(hash);
  const latStep = bbox.maxLat - bbox.minLat;
  const lonStep = bbox.maxLon - bbox.minLon;
  const precision = hash.length;

  const directions = [
    [latStep, 0],        // N
    [latStep, lonStep],  // NE
    [0, lonStep],        // E
    [-latStep, lonStep], // SE
    [-latStep, 0],       // S
    [-latStep, -lonStep], // SW
    [0, -lonStep],       // W
    [latStep, -lonStep], // NW
  ] as const;

  return directions.map(([dLat, dLon]) => {
    let nLat = lat + dLat;
    let nLon = lon + dLon;

    // Wrap longitude
    if (nLon > 180) nLon -= 360;
    else if (nLon < -180) nLon += 360;

    // Clamp latitude (poles)
    if (nLat > 90) nLat = 90;
    else if (nLat < -90) nLat = -90;

    return encodeGeohash(nLat, nLon, precision);
  });
}
