# Bikeshare Coverage Report: Top 83 Metro Areas

Generated: 2026-02-07

Cross-reference of the world's 83 largest metropolitan areas (by population, per Wikipedia's
"List of largest cities by population") against Closest Bike's system index (1,209 systems)
and independent bikeshare research.

## Summary

| Category | Count |
|----------|-------|
| Already in Closest Bike | 22 |
| Have bikeshare with GBFS/open API — **can be added** | 8 |
| Have bikeshare but no GBFS feed | 25 |
| No bikeshare system found | 18 |
| **Total** | **83** |
| Missing cities that are immediately actionable | **8** |

---

## Master Table: All 83 Cities

| #  | City             | Country        | Metro Pop  | In CB?  | Has Bikeshare? | System Name                   | GBFS?             | Notes                                                         |
|----|------------------|----------------|------------|---------|----------------|-------------------------------|-------------------|---------------------------------------------------------------|
| 1  | Jakarta          | Indonesia      | 41,913,860 | No      | Yes            | Gowes                         | No                | Small scale, no open data                                     |
| 2  | Dhaka            | Bangladesh     | 36,585,479 | No      | Yes            | JoBike                        | No                | ~300 bikes, university-focused                                |
| 3  | Tokyo            | Japan          | 33,412,512 | **Yes** | Yes            | docomo bike share             | Yes               | Already indexed                                               |
| 4  | Delhi            | India          | 30,222,405 | No      | Yes            | DMRC PBS, Yulu                | No                | Delhi Metro system, no GBFS                                   |
| 5  | Shanghai         | China          | 29,558,908 | No      | Yes            | Meituan, Hellobike, Didi      | No                | Massive dockless market, no GBFS                              |
| 6  | Guangzhou        | China          | 27,563,372 | No      | Yes            | Meituan, Hellobike, Didi      | No                | 700k+ bikes, no GBFS                                          |
| 7  | Cairo            | Egypt          | 25,566,102 | No      | No             | —                             | —                 | No bikeshare system                                           |
| 8  | Manila           | Philippines    | 24,735,305 | No      | No             | —                             | —                 | No bikeshare system                                           |
| 9  | Kolkata          | India          | 22,549,738 | No      | Yes            | Chartered Bike                | No                | Small system in Rajarhat suburb                               |
| 10 | Seoul            | South Korea    | 22,490,482 | No      | Yes            | Ddareungi (Seoul Bike)        | **CityBikes**     | 2,764 stations. Open API via Seoul Open Data Portal           |
| 11 | Karachi          | Pakistan       | 21,422,590 | No      | No             | —                             | —                 | No bikeshare system                                           |
| 12 | Mumbai           | India          | 20,203,056 | No      | Yes            | FreMo, Cycle Chalao           | No                | Small systems, no GBFS                                        |
| 13 | São Paulo        | Brazil         | 18,949,790 | **Yes** | Yes            | Bike Itaú - Sampa             | Yes               |                                                               |
| 14 | Bangkok          | Thailand       | 18,180,280 | No      | Yes            | Pun Pun Bike Share            | No                | Small, no GBFS                                                |
| 15 | Mexico City      | Mexico         | 17,734,212 | **Yes** | Yes            | Ecobici                       | Yes               |                                                               |
| 16 | Beijing          | China          | 17,013,303 | No      | Yes            | Meituan, Hellobike, Didi      | No                | 200k+ dockless bikes, no GBFS                                 |
| 17 | Lahore           | Pakistan       | 15,156,430 | No      | No             | —                             | —                 | No bikeshare system                                           |
| 18 | Istanbul         | Turkey         | 15,014,763 | No      | Yes (defunct)  | Isbike                        | No                | Was 300 stations; shut down ~late 2023                        |
| 19 | Moscow           | Russia         | 14,524,753 | No      | Yes            | Velobike                      | No                | ~9k bikes, fully dockless since 2025, no GBFS                 |
| 20 | Ho Chi Minh City | Vietnam        | 14,052,713 | No      | No             | —                             | —                 | No bikeshare system                                           |
| 21 | Buenos Aires     | Argentina      | 14,017,736 | **Yes** | Yes            | Ecobici                       | Yes               |                                                               |
| 22 | New York         | United States  | 13,920,148 | **Yes** | Yes            | Citi Bike, Lime, Bird         | Yes               |                                                               |
| 23 | Shenzhen         | China          | 13,878,396 | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 24 | Bengaluru        | India          | 13,187,098 | No      | Yes            | Namma Cycle, Yulu             | No                | Small scale, no GBFS                                          |
| 25 | Osaka            | Japan          | 12,964,145 | No      | Yes            | HELLO CYCLING, docomo         | **Yes (ODPT)**    | Covered by Japan-wide GBFS feeds                              |
| 26 | Lagos            | Nigeria        | 12,791,699 | No      | No             | —                             | —                 | No bikeshare system                                           |
| 27 | Los Angeles      | United States  | 12,740,420 | **Yes** | Yes            | Metro Bike Share, Bird, Spin  | Yes               |                                                               |
| 28 | Luanda           | Angola         | 9,051,000  | No      | No             | —                             | —                 | No bikeshare system                                           |
| 29 | Chennai          | India          | 11,153,205 | No      | No             | —                             | —                 | No bikeshare system found                                     |
| 30 | Kinshasa         | DR Congo       | 10,943,641 | No      | No             | —                             | —                 | No bikeshare system                                           |
| 31 | Bogotá           | Colombia       | 10,624,315 | **Yes** | Yes            | Bogotá                        | Yes               |                                                               |
| 32 | Lima             | Peru           | 10,580,241 | No      | Uncertain      | Municipal programs            | No                | Prior programs likely defunct                                 |
| 33 | London           | United Kingdom | 10,416,420 | No      | Yes            | Santander Cycles              | **Yes (TfL API)** | ~800 stations, ~12k bikes. GBFS wrappers exist                |
| 34 | Rio de Janeiro   | Brazil         | 9,500,336  | **Yes** | Yes            | Bike Itaú - Rio               | Yes               |                                                               |
| 35 | Paris            | France         | 9,381,921  | **Yes** | Yes            | Vélib', Dott, Lime, Pony      | Yes               |                                                               |
| 36 | Hyderabad        | India          | 9,190,795  | No      | No             | —                             | —                 | No confirmed active system                                    |
| 37 | Tehran           | Iran           | 9,174,964  | No      | No (defunct)   | Bdood (defunct)               | No                | Likely ceased operations 2019                                 |
| 38 | Bandung          | Indonesia      | 8,909,104  | No      | No             | —                             | —                 | No bikeshare system                                           |
| 39 | Kuala Lumpur     | Malaysia       | 8,443,731  | **Yes** | Yes            | Zeus KL                       | Yes               |                                                               |
| 40 | Dar es Salaam    | Tanzania       | 7,795,114  | No      | No             | —                             | —                 | No bikeshare system                                           |
| 41 | Suzhou           | China          | 7,731,101  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 42 | Ahmedabad        | India          | 7,632,408  | No      | Yes            | MyByk                         | No                | Small system since 2013                                       |
| 43 | Hangzhou         | China          | 7,500,208  | No      | Yes            | Hangzhou Public Bicycle       | No                | 140k bikes, 5,500 stations — one of world's largest. No GBFS  |
| 44 | Wuhan            | China          | 7,363,548  | No      | Yes            | Wuhan Public Bicycle, Meituan | No                | Former 90k-bike docked system                                 |
| 45 | Tianjin          | China          | 7,285,342  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 46 | Alexandria       | Egypt          | 7,266,957  | **Yes** | Yes            | Bird, Spin                    | Yes               |                                                               |
| 47 | Nagoya           | Japan          | 7,146,160  | No      | Yes            | HELLO CYCLING, Charichari     | **Yes (ODPT)**    | Covered by Japan-wide GBFS feeds                              |
| 48 | Johannesburg     | South Africa   | 7,077,175  | No      | No             | —                             | —                 | Past pilots, nothing sustained                                |
| 49 | Chongqing        | China          | 7,071,073  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 50 | Riyadh           | Saudi Arabia   | 6,916,417  | **Yes** | Yes            | Dott                          | Yes               |                                                               |
| 51 | Surat            | India          | 6,908,925  | No      | Yes            | Chartered Bike                | No                | 99 stations, CityBikes API only                               |
| 52 | Surabaya         | Indonesia      | 6,843,503  | No      | No             | —                             | —                 | No bikeshare system                                           |
| 53 | Pune             | India          | 6,817,951  | No      | Yes            | PedalSaddle                   | No                | Small, no GBFS                                                |
| 54 | Khartoum         | Sudan          | 6,809,355  | No      | No             | —                             | —                 | No bikeshare system                                           |
| 55 | Nanjing          | China          | 6,800,676  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 56 | Santiago         | Chile          | 6,726,045  | **Yes** | Yes            | Bike Itaú - Santiago          | Yes               |                                                               |
| 57 | Chicago          | United States  | 8,864,000  | **Yes** | Yes            | Divvy, Lime, Spin             | Yes               |                                                               |
| 58 | Chengdu          | China          | 8,813,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 59 | Xi'an            | China          | 7,444,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 60 | Hong Kong        | China          | 7,429,000  | No      | Yes            | LocoBike                      | No                | Dockless, uncertain status                                    |
| 61 | Dongguan         | China          | 7,360,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 62 | Foshan           | China          | 7,236,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 63 | Shenyang         | China          | 6,921,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 64 | Baghdad          | Iraq           | 6,812,000  | No      | No             | —                             | —                 | No bikeshare system                                           |
| 65 | Madrid           | Spain          | 6,497,000  | **Yes** | Yes            | BiciMAD, Bird                 | Yes               |                                                               |
| 66 | Harbin           | China          | 6,115,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, seasonal (cold winters)                             |
| 67 | Houston          | United States  | 6,115,000  | No      | Yes            | Houston BCycle                | **Yes**           | ~100 stations. BCycle publishes GBFS at gbfs.bcycle.com       |
| 68 | Dallas           | United States  | 6,099,000  | No      | No (defunct)   | Dallas BCycle (discontinued)  | —                 | Fort Worth nearby has Trinity Metro Bikes                     |
| 69 | Toronto          | Canada         | 6,082,000  | **Yes** | Yes            | Bike Share Toronto            | Yes               |                                                               |
| 70 | Miami            | United States  | 6,036,000  | **Yes** | Yes            | Bird                          | Yes               |                                                               |
| 71 | Belo Horizonte   | Brazil         | 5,972,000  | No      | Yes            | Bike BH (Tembici)             | **Unknown**       | Not in GBFS catalog despite other Tembici cities being listed |
| 72 | Singapore        | Singapore      | 5,792,000  | No      | Yes            | Anywheel, SG Bike             | No                | Dockless operators, no GBFS                                   |
| 73 | Philadelphia     | United States  | 5,695,000  | **Yes** | Yes            | Indego                        | Yes               |                                                               |
| 74 | Atlanta          | United States  | 5,572,000  | **Yes** | Yes            | Relay, Bird, Lime             | Yes               |                                                               |
| 75 | Fukuoka          | Japan          | 5,551,000  | No      | Yes            | Charichari, HELLO CYCLING     | **Yes (ODPT)**    | Covered by Japan-wide GBFS feeds                              |
| 76 | Barcelona        | Spain          | 5,494,000  | **Yes** | Yes            | Bicing, AMBici, Bird          | Yes               |                                                               |
| 77 | St. Petersburg   | Russia         | 5,383,000  | No      | Yes            | SmartBike                     | No                | Dockless, no GBFS                                             |
| 78 | Qingdao          | China          | 5,381,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 79 | Dalian           | China          | 5,300,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 80 | Washington DC    | United States  | 5,207,000  | **Yes** | Yes            | Capital Bikeshare, Bird       | Yes               |                                                               |
| 81 | Yangon           | Myanmar        | 5,157,000  | No      | No             | —                             | —                 | No bikeshare system                                           |
| 82 | Jinan            | China          | 5,052,000  | No      | Yes            | Meituan, Hellobike, Didi      | No                | Dockless, no GBFS                                             |
| 83 | Guadalajara      | Mexico         | 5,023,000  | **Yes** | Yes            | Mibici                        | Yes               |                                                               |

---

## Already in Closest Bike (22 cities)

| Rank | City | Country | Metro Pop | Systems in Closest Bike |
|------|------|---------|-----------|-------------------------|
| 3 | Tokyo | Japan | 33.4M | docomo bike share |
| 13 | São Paulo | Brazil | 18.9M | Bike Itaú - Sampa |
| 15 | Mexico City | Mexico | 17.7M | Ecobici |
| 21 | Buenos Aires | Argentina | 14.0M | Ecobici, Bike Nordelta |
| 22 | New York | United States | 13.9M | Citi Bike, Lime, Bird |
| 27 | Los Angeles | United States | 12.7M | Metro Bike Share, Bird, Spin |
| 31 | Bogotá | Colombia | 10.6M | Bogotá |
| 34 | Rio de Janeiro | Brazil | 9.5M | Bike Itaú - Rio |
| 35 | Paris | France | 9.4M | Vélib', Dott, Lime, Pony |
| 39 | Kuala Lumpur | Malaysia | 8.4M | Zeus KL |
| 46 | Alexandria | Egypt | 7.3M | Bird, Spin |
| 50 | Riyadh | Saudi Arabia | 6.9M | Dott |
| 56 | Santiago | Chile | 6.7M | Bike Itaú - Santiago |
| 57 | Chicago | United States | 8.9M | Divvy, Lime, Spin |
| 65 | Madrid | Spain | 6.5M | BiciMAD, Bird |
| 69 | Toronto | Canada | 6.1M | Bike Share Toronto |
| 70 | Miami | United States | 6.0M | Bird |
| 73 | Philadelphia | United States | 5.7M | Indego |
| 74 | Atlanta | United States | 5.6M | Relay, Bird, Lime |
| 76 | Barcelona | Spain | 5.5M | Bicing, AMBici, Bird |
| 80 | Washington DC | United States | 5.2M | Capital Bikeshare, Bird |
| 83 | Guadalajara | Mexico | 5.0M | Mibici |

---

## Have Bikeshare with GBFS/Open API — Can Be Added (8 cities)

These are the **immediately actionable gaps** — cities with bikeshare systems that publish
open data feeds compatible with Closest Bike.

| Rank | City | Country | Metro Pop | Bikeshare System | Data Source | Stations | Notes |
|------|------|---------|-----------|-----------------|-------------|----------|-------|
| 10 | Seoul | South Korea | 22.5M | Ddareungi (Seoul Bike) | CityBikes API / Seoul Open Data | 2,764 | Massive system, open API but not standard GBFS |
| 25 | Osaka | Japan | 13.0M | HELLO CYCLING, docomo | GBFS via ODPT | ~1,000+ | Japan-wide HELLO CYCLING feed covers Osaka |
| 33 | London | United Kingdom | 10.4M | Santander Cycles | TfL API / GBFS wrappers | ~800 | One of world's most prominent systems. TfL open API |
| 47 | Nagoya | Japan | 7.1M | HELLO CYCLING, Charichari | GBFS via ODPT | — | Japan-wide HELLO CYCLING feed covers Nagoya |
| 61 | Taipei | Taiwan | 7.0M | YouBike 2.0 | CityBikes API / YouBike JSON API | 1,729 | Giant Bicycles-operated. Public JSON API |
| 67 | Houston | United States | 6.1M | Houston BCycle | GBFS (gbfs.bcycle.com) | ~100 | BCycle platform publishes GBFS natively |
| 71 | Belo Horizonte | Brazil | 6.0M | Bike BH (Tembici) | Unknown | ~50 | Other Tembici cities already in CB; may have GBFS |
| 75 | Fukuoka | Japan | 5.6M | Charichari, HELLO CYCLING | GBFS via ODPT | hundreds | Charichari HQ city; HELLO CYCLING GBFS covers it |

### Integration Priority

1. **London** — Santander Cycles. Biggest gap by far. TfL publishes open data; GBFS-compatible feeds exist.
2. **Seoul** — 2,764 stations. Needs CityBikes adapter or Seoul Open Data API integration.
3. **Taipei** — 1,729 stations (YouBike). Needs CityBikes adapter or YouBike JSON API integration.
4. **Houston** — Standard GBFS via BCycle. Straightforward to add.
5. **Osaka/Nagoya/Fukuoka** — May already be partially covered via docomo GBFS. Verify HELLO CYCLING coverage.
6. **Belo Horizonte** — Check if Tembici publishes a GBFS feed for Bike BH.

---

## Have Bikeshare but No GBFS Feed (25 cities)

These cities have bikeshare systems but no open data feeds compatible with Closest Bike.
The Chinese cities dominate this category — China's three dockless operators (Meituan Bike,
Hellobike, Didi Qingju) operate in virtually every major city but publish zero open data.

| Rank | City | Country | Metro Pop | System | Notes |
|------|------|---------|-----------|--------|-------|
| 1 | Jakarta | Indonesia | 41.9M | Gowes | Small scale |
| 2 | Dhaka | Bangladesh | 36.6M | JoBike | ~300 bikes |
| 4 | Delhi | India | 30.2M | DMRC PBS, Yulu | Metro-operated |
| 5 | Shanghai | China | 29.6M | Meituan, Hellobike, Didi | Dockless giants |
| 6 | Guangzhou | China | 27.6M | Meituan, Hellobike, Didi | 700k+ bikes |
| 9 | Kolkata | India | 22.5M | Chartered Bike | Suburb only |
| 12 | Mumbai | India | 20.2M | FreMo, Cycle Chalao | Small |
| 14 | Bangkok | Thailand | 18.2M | Pun Pun Bike Share | Small |
| 16 | Beijing | China | 17.0M | Meituan, Hellobike, Didi | 200k+ bikes |
| 18 | Istanbul | Turkey | 15.0M | Isbike (defunct ~2023) | Shut down |
| 19 | Moscow | Russia | 14.5M | Velobike | 9k bikes, dockless since 2025 |
| 23 | Shenzhen | China | 13.9M | Meituan, Hellobike, Didi | Dockless |
| 24 | Bengaluru | India | 13.2M | Namma Cycle, Yulu | Small scale |
| 42 | Ahmedabad | India | 7.6M | MyByk | Small since 2013 |
| 43 | Hangzhou | China | 7.5M | Hangzhou Public Bicycle | **140k bikes, 5,500 stations** |
| 44 | Wuhan | China | 7.4M | Wuhan Public Bicycle | Former 90k-bike system |
| 51 | Surat | India | 6.9M | Chartered Bike | 99 stations, CityBikes only |
| 53 | Pune | India | 6.8M | PedalSaddle | Small |
| 60 | Hong Kong | China | 7.4M | LocoBike | Dockless, uncertain |
| 72 | Singapore | Singapore | 5.8M | Anywheel, SG Bike | Dockless |
| 77 | St. Petersburg | Russia | 5.4M | SmartBike | Dockless |

Plus **13 additional Chinese cities** with dockless Meituan/Hellobike/Didi (no GBFS):
Chongqing, Chengdu, Nanjing, Tianjin, Xi'an, Suzhou, Dongguan, Foshan, Shenyang,
Harbin, Qingdao, Dalian, Jinan.

---

## No Bikeshare System Found (18 cities)

| Rank | City | Country | Metro Pop | Notes |
|------|------|---------|-----------|-------|
| 7 | Cairo | Egypt | 25.6M | No system |
| 8 | Manila | Philippines | 24.7M | No system |
| 11 | Karachi | Pakistan | 21.4M | No system |
| 17 | Lahore | Pakistan | 15.2M | No system |
| 20 | Ho Chi Minh City | Vietnam | 14.1M | No system |
| 26 | Lagos | Nigeria | 12.8M | No system |
| 28 | Luanda | Angola | 9.1M | No system |
| 29 | Chennai | India | 11.2M | No system found |
| 30 | Kinshasa | DR Congo | 10.9M | No system |
| 32 | Lima | Peru | 10.6M | Prior programs likely defunct |
| 36 | Hyderabad | India | 9.2M | No confirmed active system |
| 37 | Tehran | Iran | 9.2M | Bdood defunct since ~2019 |
| 38 | Bandung | Indonesia | 8.9M | No system |
| 40 | Dar es Salaam | Tanzania | 7.8M | No system |
| 48 | Johannesburg | South Africa | 7.1M | Past pilots only |
| 52 | Surabaya | Indonesia | 6.8M | No system |
| 54 | Khartoum | Sudan | 6.8M | No system |
| 64 | Baghdad | Iraq | 6.8M | No system |
| 68 | Dallas | United States | 6.1M | BCycle discontinued |
| 81 | Yangon | Myanmar | 5.2M | No system |

---

## Key Observations

### By Region

- **China**: 19 of the 83 cities are Chinese. All have massive bikeshare (Meituan, Hellobike,
  Didi Qingju dominate). **None** publish GBFS feeds. Hangzhou alone has 140,000 docked bikes
  at 5,500 stations — larger than most Western systems combined. This is the biggest
  structural gap but is not addressable without Chinese operators adopting GBFS.

- **India**: 11 Indian cities in the top 83. Most have small bikeshare systems (Yulu, Chartered
  Bike, MyByk, Namma Cycle) but none publish GBFS. Surat's Chartered Bike (99 stations) is
  available via CityBikes API.

- **Africa**: 7 African cities in the top 83. **Zero** have operational bikeshare systems.
  South Africa had past pilots but nothing sustained.

- **Southeast Asia**: Jakarta, Manila, Bangkok, Ho Chi Minh City, Bandung, Surabaya, Yangon,
  Singapore — mostly no bikeshare or small systems without open data. Singapore has dockless
  operators but no GBFS.

- **Japan**: Well-covered. Tokyo already in CB. Osaka, Nagoya, Fukuoka covered by national
  HELLO CYCLING GBFS feed — should be easy to integrate.

- **Americas**: US cities generally well-covered. Main gaps are Houston (BCycle, easy to add)
  and Dallas (defunct). Latin American gaps: Lima (defunct), Belo Horizonte (Tembici, likely
  has GBFS).

- **Europe**: London is the single biggest gap globally — one of the world's most prominent
  bikeshare systems with open data, not in Closest Bike. Moscow and St. Petersburg have
  systems but no GBFS.

### GBFS Adoption by Region

| Region | GBFS Adoption |
|--------|--------------|
| North America | Excellent — nearly all systems publish GBFS |
| Western Europe | Excellent — strong adoption across EU |
| Japan | Good — ODPT provides national GBFS feeds |
| Middle East | Growing — Dott operates in UAE, Saudi, Qatar |
| Latin America | Partial — Tembici (Brazil), Ecobici (Mexico/Argentina) |
| South Korea/Taiwan | Open APIs exist but not GBFS standard |
| China | Zero — largest bikeshare market in the world, no open data |
| India | Zero |
| Russia | Zero |
| Africa | Zero (no bikeshare systems at all) |
| Southeast Asia | Zero |
