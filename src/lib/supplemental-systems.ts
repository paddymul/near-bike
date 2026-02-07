import type { GbfsSystem } from "../types/gbfs.js";

/**
 * Systems not listed in MobilityData's systems.csv but reachable
 * via CityBikes GBFS v2.3 wrappers (api.citybik.es).
 *
 * Add entries here for any system that has a working GBFS endpoint
 * but isn't in the upstream catalog.
 */
export const SUPPLEMENTAL_SYSTEMS: GbfsSystem[] = [
  {
    country_code: "GB",
    name: "Santander Cycles",
    location: "London, UK",
    system_id: "santander-cycles",
    url: "https://tfl.gov.uk/modes/cycling/santander-cycles",
    auto_discovery_url:
      "https://api.citybik.es/gbfs/2/santander-cycles/gbfs.json",
    supported_versions: ["2.3"],
    auth_info_url: null,
    auth_type: null,
    auth_param_name: null,
  },
  {
    country_code: "KR",
    name: "Ddareungi (Seoul Bike)",
    location: "Seoul, South Korea",
    system_id: "seoul-bike",
    url: "https://www.bikeseoul.com/",
    auto_discovery_url:
      "https://api.citybik.es/gbfs/2/seoul-bike/gbfs.json",
    supported_versions: ["2.3"],
    auth_info_url: null,
    auth_type: null,
    auth_param_name: null,
  },
  {
    country_code: "TW",
    name: "YouBike 2.0",
    location: "Taipei, Taiwan",
    system_id: "youbike-taipei",
    url: "https://youbike.com.tw/",
    auto_discovery_url:
      "https://api.citybik.es/gbfs/2/youbike-taipei/gbfs.json",
    supported_versions: ["2.3"],
    auth_info_url: null,
    auth_type: null,
    auth_param_name: null,
  },
  {
    country_code: "JP",
    name: "HELLO CYCLING",
    location: "Japan (nationwide)",
    system_id: "hellocycling-japan",
    url: "https://www.hellocycling.jp/",
    auto_discovery_url:
      "https://api-public.odpt.org/api/v4/gbfs/hellocycling/gbfs.json",
    supported_versions: ["2.3"],
    auth_info_url: null,
    auth_type: null,
    auth_param_name: null,
  },
];
