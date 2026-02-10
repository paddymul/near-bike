# Bikeshare Systems - Special Cases & Notes

This document tracks special handling, duplicates, and curation decisions for bikeshare systems in Closest Bike.

## Supplemental Systems

Systems in `src/lib/supplemental-systems.ts` are not in MobilityData's official systems.csv but have working GBFS feeds accessible via CityBikes wrappers or other sources.

### Currently Added (3 systems)

| System | Location | Stations | Source | Notes |
|--------|----------|----------|--------|-------|
| **Santander Cycles** | London, UK | 800 | CityBikes API | Major gap in coverage - London is #33 largest metro globally |
| **Ddareungi (Seoul Bike)** | Seoul, South Korea | 2,764 | CityBikes API | 2nd largest system by stations in Closest Bike |
| **YouBike 2.0** | Taipei, Taiwan | 1,729 | CityBikes API | Major Asian metro coverage |

## Duplicates & Overlaps

### Removed Duplicates

**hellocycling-japan** (Removed 2026-02-08)
- **Issue**: Duplicate of `hellocycling` system already in MobilityData catalog
- **Both used identical URL**: `api-public.odpt.org/api/v4/gbfs/hellocycling/gbfs.json`
- **Impact**: Was causing duplicate station counts (13,342 vs 13,332)
- **Resolution**: Removed from supplemental-systems.ts. Use `hellocycling` from main catalog instead.

### Known Overlaps (Intentionally Kept)

**docomo-cycle vs docomo-cycle-tokyo**
- **docomo-cycle**: 5,460 stations (nationwide Japan)
- **docomo-cycle-tokyo**: 1,758 stations (Tokyo only)
- **Overlap**: All 1,758 Tokyo stations exist in both feeds
- **Why keep both?**
  - Both are in official MobilityData catalog
  - Tokyo feed may have different update frequency
  - Useful for Tokyo-specific queries
  - Tile-based architecture handles duplication via "shared systems" logic
- **Recommendation**: Keep both, planner will mark as shared system

## Japan Systems Landscape

### Complete Inventory (4 systems in catalog)

| System | Coverage | Stations | Bikes | Strategy |
|--------|----------|----------|-------|----------|
| **HELLO CYCLING** | 23 prefectures | 13,341 | ~44,600 | Suburban/residential areas nationwide |
| **docomo-cycle** | 20+ cities | 5,460 | ~21,100 | Urban cores, business districts |
| **docomo-cycle-tokyo** | Tokyo only | 1,758 | ~8,900 | Subset of docomo-cycle |
| **kotobike** | Japan | ? | ? | Independent system |
| **CyclOcity** | Toyama | ? | ? | Single city system |

**Note**: HELLO CYCLING (OpenStreet) and Docomo announced port-sharing partnership in 2024, allowing cross-system rentals.

### Geographic Distribution

**HELLO CYCLING** - Top prefectures:
- Kanagawa: 2,295 stations (Yokohama area)
- Saitama: 2,128 (Tokyo suburbs)
- Chiba: 1,372 (Tokyo suburbs)
- Also covers: Okinawa, Osaka, Nagoya, Fukuoka, and 16+ other prefectures

**Docomo** - Focused on:
- Central Tokyo wards (Chiyoda, Minato, Shibuya, etc.)
- Yokohama city center
- 20+ major city centers

## Systems Not Added

### Houston BCycle
- **Status**: Shut down June 30, 2024
- **Reason**: Financial difficulties, declining ridership
- **Source**: [Houston Public Media](https://www.houstonpublicmedia.org/articles/news/transportation/2024/06/14/490790/houston-bcycle-to-shut-down-at-end-of-june-after-12-year-ride/)

### Belo Horizonte (Bike BH / Tembici)
- **Status**: Operating but no GBFS feed found
- **Operator**: Tembici (operates other Brazilian systems with GBFS)
- **Notes**: Not in CityBikes catalog, could not locate public GBFS endpoint
- **Potential**: May be added if Tembici publishes feed

## Known Issues

### Bike Count = 0 for Japan Systems
- **Affected**: All 4 Japan systems show `bike_count: 0` in our database
- **Reality**: GBFS feeds have real-time availability (74,603 total bikes available as of 2026-02-08)
- **Cause**: Aggregation logic not extracting `num_bikes_available` from station_status properly
- **Impact**: Station counts are correct, but bike availability shows as 0
- **TODO**: Fix bike count aggregation for ODPT-sourced feeds

## Coverage Achievements

### Top 83 Metro Areas - Low Hanging Fruit Added
From bikeshare-coverage-report.md analysis, we successfully added:

✅ **London** (#33 largest metro, 10.4M) - 800 stations
✅ **Seoul** (#10 largest metro, 22.5M) - 2,764 stations
✅ **Taipei** (#61 by some rankings, 7.0M) - 1,729 stations
✅ **Osaka/Nagoya/Fukuoka** - Covered by HELLO CYCLING nationwide feed

**Still Missing from Top 83** (with GBFS potential):
- None identified - other missing systems either have no GBFS feed or are discontinued

## References

- [MobilityData GBFS Systems Catalog](https://github.com/MobilityData/gbfs/blob/master/systems.csv)
- [CityBikes API Networks](https://api.citybik.es/v2/networks)
- [ODPT (Japan Public Transport Open Data)](https://www.odpt.org/en/)
- [Bikeshare Coverage Report](./bikeshare-coverage-report.md)

---

**Last Updated**: 2026-02-08
**Maintainer**: Claude Code assisted development
