'use strict';

/**
 * Granular sector classification for NSE/BSE stocks.
 *
 * Base classification: NSE index constituent CSVs (real "Industry" column)
 *   - Nifty Total Market (750), Nifty 500, Smallcap 250, Microcap 250
 * Then refined into 70+ granular sectors using company-name keywords
 * (Paint, Shipping, Cement, Tiles, Tyres, Defence, etc.).
 *
 * No demo data: if a stock is not in the NSE lists, we use name keywords,
 * then the curated fallback map, else "Other / Unclassified".
 */

const fs = require('fs');
const path = require('path');
const fetchImpl = globalThis.fetch || require('node-fetch');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const CACHE_FILE = path.join(__dirname, 'industry-cache.json');
const NSE_FILES = [
  'ind_niftytotalmarket_list.csv',
  'ind_nifty500list.csv',
  'ind_niftysmallcap250list.csv',
  'ind_niftymicrocap250_list.csv'
];

let map = null;
let loading = null;

function parseCsv(text) {
  return String(text || '').split(/\r?\n/).map(line => {
    const out = []; let cur = ''; let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
        else quoted = !quoted;
      } else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(x => x.trim());
  }).filter(r => r.length > 1);
}

async function fetchCsv(file) {
  const url = 'https://archives.nseindia.com/content/indices/' + file;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 15000) : null;
  try {
    const r = await fetchImpl(url, {
      headers: { 'User-Agent': UA, 'Accept': '*/*', 'Referer': 'https://www.nseindia.com/' },
      signal: ctrl ? ctrl.signal : undefined
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { if (timer) clearTimeout(timer); }
}

async function load() {
  if (map) return map;
  if (loading) return loading;
  loading = (async () => {
    // disk cache 7 din
    try {
      const j = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      if (j && j.time && Date.now() - j.time < 7 * 86400000 && j.map && Object.keys(j.map).length > 100) {
        map = j.map;
        return map;
      }
    } catch (e) { /* fresh fetch */ }

    const out = {};
    for (const file of NSE_FILES) {
      try {
        const rows = parseCsv(await fetchCsv(file));
        if (!rows.length) continue;
        const head = rows[0].map(h => h.toLowerCase());
        const iName = head.findIndex(h => h.includes('company name'));
        const iInd = head.findIndex(h => h === 'industry');
        const iSym = head.findIndex(h => h === 'symbol');
        if (iSym < 0 || iInd < 0) continue;
        for (let i = 1; i < rows.length; i++) {
          const r = rows[i];
          const sym = String(r[iSym] || '').toUpperCase().trim();
          const ind = String(r[iInd] || '').trim();
          if (!sym || !ind) continue;
          if (!out[sym]) out[sym] = { name: String(r[iName] || '').trim(), industry: ind };
        }
      } catch (e) { /* next file */ }
    }
    map = out;
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify({ time: Date.now(), map: out })); } catch (e) { /* ignore */ }
    return map;
  })();
  try { return await loading; } finally { loading = null; }
}

/* ---------------- granular rules ---------------- */
/* Order matters: specific sectors pehle, broad baad mein. */
const RULES = [
  ['REIT & InvIT', /REIT|INVIT|INV IT|EMBASSY OFFICE|MINDSPACE|BROOKFIELD/],
  ['Housing Finance', /HOUSING FINANCE|HOME FINANCE|AAVAS|APTUS|CAN FIN|GRUH|HUDCO|PNB HOUSING|LIC HOUSING/],
  ['Microfinance', /MICROFINANCE|MICRO FINANCE|CREDITACCESS|SPANDANA|SATIN|ESAF|EQUITAS|UJJIVAN/],
  ['Insurance', /INSURANCE|ASSURANCE|LIFE INSUR|GENERAL INSUR|STAR HEALTH|NIACL|GIC|ICICI LOMBARD|MAX FINANCIAL/],
  ['Asset Mgmt & Broking', /ASSET MANAGEMENT|AMC\b|BROKING|SECURITIES|WEALTH|MOTILAL OSWAL|ANGEL ONE|NUVAMA|GEOJIT|360 ONE|CENTRUM|RELIGARE|CDSL|CAMS|KFINTECH/],
  ['Fintech & Payments', /FINTECH|PAYMENTS?|PAYTM|POLICYBAZAAR|BILLDESK|MOBIKWIK|ZAGGLE|PINE LABS|RAZORPAY/],
  ['Banks', /\bBANK\b|BANKING/],

  ['Paints & Coatings', /PAINT|COATING|ASIAN PAINT|BERGER|AKZO|KANSAI|INDIGO PAINTS|SHRIRAM PAINTS/],
  ['Cement', /CEMENT|ULTRATECH|AMBUJA|ACC LTD|SHREE CEMENT|JK CEMENT|HEIDELBERG|BIRLA CORPORATION|DALMIA|PRISM|JK LAKSHMI|RAMCO|ORIENT CEMENT/],
  ['Tiles & Sanitaryware', /TILE|SANITARY|BATHWARE|CERAMIC|KAJARIA|SOMANY|CERA|JOHNSON|NITCO|EURO CERAMIC/],
  ['Glass & Ceramics', /GLASS|SAINT.GOBAIN|BOROSIL|AGI GREENPAC|HINDUSTHAN NATIONAL GLASS/],
  ['Plywood & Laminates', /PLYWOOD|LAMINAT|PLY BOARD|GREENPLY|CENTURY PLY|MERINO|AIRO LAM|ARCHIDPLY|RUSHIL/],

  ['Shipping & Marine', /SHIPPING|SHIPYARD|MARINE|DREDG|SCI\b|GREAT EASTERN SHIPPING|COCHIN SHIPYARD|MAZAGON|GARDEN REACH/],
  ['Ports & Logistics', /PORT\b|PORTS|LOGISTIC|CONCOR|WAREHOUS|COLD CHAIN|SUPPLY CHAIN|COURIER|BLUE DART|DELHIVERY|ALLCARGO|TCI\b|VRL|GATI|MAHINDRA LOGISTICS|JSW INFRA/],
  ['Airlines', /AIRLINE|AVIATION|INDIGO|SPICEJET|JET AIRWAYS|AIR INDIA/],
  ['Railways', /RAIL|WAGON|LOCOMOTIVE|TITAGARH|TEXMACO|JUPITER WAGON|RVNL|IRCON|RITES|IRFC|CONTAINER CORP/],
  ['Defence', /DEFENCE|DEFENSE|AEROSPACE|HINDUSTAN AERONAUT|BHARAT ELECTRON|BHARAT DYNAMICS|SOLAR INDUSTRIES|DATAPATTNS|PARAS DEFENCE|ASTRA MICROWAVE|MAZAGON|GRSE/],

  ['Tyres', /TYRE|TYRES|MRF\b|APOLLO TYRES|CEAT|JK TYRE|BALKRISHNA|GOODYEAR|TVS SHRIRAM/],
  ['Two Wheelers', /HERO MOTOCORP|TVS MOTOR|BAJAJ AUTO|EICHER MOTORS|ROYAL ENFIELD|OLA ELECTRIC/],
  ['Commercial Vehicles', /ASHOK LEYLAND|VST TILLERS|ESCORTS|FORCE MOTORS|SML ISUZU/],
  ['Auto OEM', /MARUTI|TATA MOTORS|M&M|MAHINDRA & MAHINDRA|HYUNDAI MOTOR|KIA MOTOR|ATUL AUTO/],
  ['Auto Components', /AUTO|MOTOR|AXLE|WHEEL|BRAKE|CLUTCH|PISTON|SUSPENSION|BATTERY|EXIDE|AMARA RAJA|SONA COMSTAR|ENDURANCE|MINDA|BOSCH|MOTHERSON|SUNDRAM|SUBROS|JAMNA AUTO|LUMAX|UNO MINDA|CRAFTSMAN/],

  ['Pharma & APIs', /PHARMA|DRUG|REMEDIES|LABORATOR|BIOCON|LUPIN|CIPLA|SUN PHARMA|DR REDDY|DIVIS|AUROBINDO|ZYDUS|TORRENT PHARMA|ALKEM|GLENMARK|AJANTA|NATCO|GRANULES|LAURUS|AARTI DRUGS|SYNGENE|VIMTA/],
  ['Hospitals', /HOSPITAL|APOLLO HOSP|FORTIS|MAX HEALTH|NARAYANA|MEDANTA|KIMS|RAINBOW|ASTER|YATHARTH|ARTEMIS/],
  ['Diagnostics', /DIAGNOSTIC|PATHLAB|PATH LAB|METROPOLIS|DR LAL|THYROCARE|VIJAYA DIAGNOSTIC|SURAKSHA/],
  ['Medical Devices', /MEDICAL DEVICE|SURGICAL|POLYMED|OPTICAL|LENS|HEALTHCARE EQUIP|NUREX|INNOVA CAPTAB/],

  ['Semiconductor & EMS', /SEMICONDUCTOR|CHIP\b|DIXON|KAYNES|SYRMA|AMBER ENTERPRISE|PG ELECTROPLAST|SGS TEK|CYIENT DLM|ASM TECHNOLOG|MICROCHIP/],
  ['IT Hardware & Electronics', /ELECTRONIC|COMPUTER|HARDWARE|TEJAS NETWORK|ITI\b|HFCL|STERLITE TECH|OPTICAL FIBRE/],
  ['Software Products & SaaS', /SAAS|CLOUD|PLATFORM|TANLA|ROUTE MOBILE|NAUKRI|INDIAMART|JUST DIAL|CARTRADE|INFIBEAM|AFFLE|RATEGAIN|NEWGEN|MASTEK|PERSISTENT|KPIT|CYIENT|COFORGE|LTIM|MPHASIS|TATA ELXSI|INTELLECT|BIRLASOFT|HEXAWARE|ZENSAR|SONATA|SASKEN|SUBEX|8K MILES|ECLERX/],
  ['IT Services', /SOFTWARE|INFOTECH|TECHNOLOG|SYSTEMS|SOLUTIONS|CONSULT|TCS\b|INFOSYS|WIPRO|HCL TECH|TECH MAHINDRA|L&T TECH|CAPGEMINI|ACCENTURE/],

  ['Telecom Services', /BHARTI AIRTEL|VODAFONE|IDEA\b|TELECOM|TATA COMMUNIC|MTNL|RAILTEL/],
  ['Telecom Equipment', /TELECOM EQUIP|HFCL|STERLITE TECH|TEJAS|ITI\b|PARAMOUNT COMMUNIC/],
  ['Media & Entertainment', /MEDIA|ENTERTAIN|PVR|INOX|SUN TV|ZEE|NETWORK18|TV18|DISH TV|HATHWAY|SAREGAMA|TIPS|BALAJI TELE|NAZARA|GAMING/],
  ['Publishing & Printing', /PUBLISH|PRINT|JAGRAN|DB CORP|HT MEDIA|SANDESH|D B CORP|LOKSATTA/],

  ['Hotels & Restaurants', /HOTEL|RESORT|RESTAURANT|QSR|JUBILANT FOOD|DEVVYANI|SAPPHIRE|BARBEQUE|WESTLIFE|DOMINO|CAFE COFFEE|SPECIALITY REST/],
  ['Travel & Tourism', /TRAVEL|TOUR|IRCTC|THOMAS COOK|EASEMYTRIP|MAKE MY TRIP|YATRA/],
  ['Retail', /RETAIL|MART\b|STORES?\b|DMART|TRENT|V-MART|VMART|SHOPPERS STOP|ADITYA BIRLA FASHION|SPENCERS|VISHAL MEGA|METRO CASH/],
  ['E-commerce & Internet', /E-COMMERCE|ECOMMERCE|NYKAA|ZOMATO|SWIGGY|INDIAMART|JUST DIAL|CARTRADE|INFO EDGE|NAUKRI|URBAN COMPANY|HONASA/],

  ['Gold & Jewellery', /JEWELL|GOLD|KALYAN|SENCO|PC JEWELLER|RAJESH EXPORT|THANGAMAYIL|TITAN/],
  ['Diamonds & Gems', /DIAMOND|GEMS|GEM\b|RUBY|KGK|ASIAN STAR/],
  ['Watches & Eyewear', /WATCH|EYEWEAR|LENS|OPTICAL|TITAN|ETHOS|LUXURY TIME/],
  ['Footwear & Leather', /FOOTWEAR|SHOE|LEATHER|BATA|RELAXO|METRO BRANDS|CAMPUS ACTIVEWEAR|PAGE INDUSTRIES|LIBERTY SHOES|KHADIM|MIRZA INTERNATIONAL/],
  ['Apparel & Fashion', /APPAREL|FASHION|GARMENT|CLOTHING|DENIM|ABFRL|ADITYA BIRLA FASHION|RAYMOND|TRENT|KEWAL KIRAN/],
  ['Textiles', /TEXTILE|COTTON|YARN|FABRIC|SPINNING|WEAVING|TERRY|RUG|WELSPUN|ARVIND|TRIDENT|VARDHMAN|KPR MILL|SANGAM|RSWM|NAHAR|SUTLEJ|JINDAL WORLDWIDE/],

  ['Paper & Packaging', /PAPER|PACKAGING|CARTON|BOX\b|LABEL|FLEXIBLE PACK|UFLEX|EPL\b|BALLARPUR|TNPL|WEST COAST PAPER|ORIENT PAPER|SESHASAYEE|JKPAPER/],
  ['Agrochemicals & Fertilizers', /FERTILIZ|AGRO|PESTICIDE|CROP|SEED|INSECTICIDE|RALLIS|UPL\b|PI INDUSTRIES|COROMANDEL|CHAMBAL|GNFC|RCF\b|DEEPAK FERT|BAYER CROP|SUMICHEM|DHANUKA|SHARDA CROP|KAVERI SEED/],
  ['Dyes & Pigments', /DYE|PIGMENT|COLORANT|ATUL\b|BODAL CHEM|DYNEMIC|KIRI INDUSTRIES|SUDARSHAN CHEM/],
  ['Petrochemicals', /PETROCHEM|POLYMER|POLYPROPYLENE|PVC|STYRENE|VINYL|SUPREME PETRO|BHANSALI|EPIGRAL|AARTI INDUSTRIES/],
  ['Plastics & Rubber', /PLASTIC|RUBBER|MOULD|PIPE|FINPIPE|ASTRAL|SUPREME IND|PRINCE PIPE|POLYPLEX|COSMO FIRST|JINDAL POLY/],
  ['Chemicals & Specialty', /CHEMICAL|SPECIALTY|ADHESIVE|RESIN|SOLVENT|FLUORO|REFRIGERANT|SRF\b|NAVIN FLUOR|DEEPAK NITRITE|ALKYL AMINE|AARTI\b|VINATI|BASF|GODREJ INDUSTRIES|TATA CHEM|GHCL|NOCIL|FINE ORGANIC|CLEAN SCIENCE/],

  ['Steel', /STEEL|TATA STEEL|JSW STEEL|SAIL\b|JINDAL STEEL|APL APOLLO|RATNAMANI|WELSPUN CORP|JINDAL SAW|MAHARASHTRA SEAMLESS/],
  ['Aluminium', /ALUMIN|HINDALCO|NATIONAL ALUMIN|NALCO|VEDANTA/],
  ['Copper & Zinc', /COPPER|ZINC|HIND COPPER|HINDUSTAN ZINC|HINDZINC/],
  ['Iron Ore & Mining', /IRON ORE|MINING|MINERAL|NMDC|MOIL|GMDC|SANDUR|LLOYDS METALS/],
  ['Coal', /COAL|COAL INDIA/],
  ['Metals & Mining', /METAL|ALLOY|FERRO|GRAPHITE|HEG\b|GRAPHITE INDIA/],

  ['Oil Exploration & Production', /OIL EXPLOR|EXPLORATION|ONGC|OIL INDIA|CAIRN|HOEC|SELAN EXPLOR/],
  ['Refining & Marketing', /REFIN|PETROLEUM|IOC\b|BPCL|HPCL|RELIANCE INDUSTRIES|INDIAN OIL/],
  ['Gas Distribution & LNG', /GAS\b|LNG|PIPELINE|GAIL|PETRONET|IGL|MGL|GUJARAT GAS|ATGL|ADANI TOTAL GAS|AEGIS LOGISTICS/],

  ['Renewable Energy', /RENEWABLE|SOLAR|WIND|GREEN ENERGY|ADANI GREEN|ACME SOLAR|SUZLON|INOX WIND|WAAREE|PREMIER ENERGIES|WEBSOL/],
  ['Power Transmission & Distribution', /TRANSMISSION|POWER GRID|POWERGRID|DISTRIBUTION|TORRENT POWER|ADANI ENERGY/],
  ['Power Generation', /POWER|ENERGY|ELECTRICITY|NTPC|TATA POWER|JSW ENERGY|CESC|SJVN|NHPC|NEEPCO|ADANI POWER/],

  ['Electrical Equipment', /ELECTRICAL|WIRE|CABLE|SWITCHGEAR|TRANSFORMER|ABB\b|SIEMENS|HAVELLS|POLYCAB|KEI INDUSTRIES|V-GUARD|VGUARD|CROMPTON|BAJAJ ELECTRICALS|SCHNEIDER|LEGRAND|FINOLEX|RR KABEL/],
  ['Bearings', /BEARING|SKF|TIMKEN|SCHAEFFLER|NRB|MENON BEARING/],
  ['Heavy Engineering & Capital Goods', /ENGINEERING|MACHINERY|EQUIPMENT|CAPITAL GOODS|THERMAX|BHEL|LARSEN|L&T|CUMMINS|KIRLOSKAR|AIA ENGINEERING|ELECON|TRF|PRAJ INDUSTRIES|ISGEC|HERCULES HOISTS/],

  ['Real Estate', /REALTY|REAL ESTATE|PROPERTIES|ESTATES|DLF|GODREJ PROP|OBEROI|LODHA|PRESTIGE|BRIGADE|SOBHA|PHOENIX MILLS|MAHINDRA LIFESPACE|SUNTECK|ANANT RAJ|PURAVANKARA/],
  ['Construction & Infra', /CONSTRUCTION|INFRA|BUILDCON|IRB|NCC\b|KEC INTERNATIONAL|PNC|GR INFRA|NBCC|ASHOKA|GAYATRI PROJECTS|DILIP BUILDCON|MAN INFRACON/],

  ['Dairy', /DAIRY|MILK|AMUL|HERITAGE FOOD|HATSUN|DODLA|PARAG MILK/],
  ['Sugar', /SUGAR|ETHANOL|BALRAMPUR|DHAMPUR|TRIVENI|SHREE RENUKA|EPL\b/],
  ['Tea & Coffee', /TEA\b|COFFEE|PLANTATION|MCFARLAND|GOODRICKE|JAY SHREE TEA|CCL PRODUCTS/],
  ['Tobacco', /TOBACCO|CIGARETTE|ITC\b|VST INDUSTRIES|GODFREY PHILLIPS/],
  ['Food & Beverages', /FOOD|BEVERAGE|SNACK|BAKERY|CONFECTION|SPICES|RICE|EDIBLE OIL|BREWER|DISTILL|SPIRIT|LIQUOR|UNITED SPIRITS|RADICO|VBL\b|VARUN BEVERAGE|NESTLE|BRITANNIA|DABUR|MARICO|HATSUN/],
  ['Personal Care & Cosmetics', /PERSONAL CARE|COSMETIC|BEAUTY|SOAP|SHAMPOO|ORAL CARE|HONASA|EMAMI|COLPAL|GILLETTE|P&G|PGHH|GODREJ CONSUMER|BAJAJ CONSUMER/],
  ['Household Products', /HOME CARE|DETERGENT|CLEANING|HYGIENE/],

  ['Pumps & Compressors', /PUMP|COMPRESSOR|KSB\b|SHAKTI PUMP|KIRLOSKAR|ELGI EQUIP|GARDNER DENVER/],
  ['Stationery & Writing', /STATIONERY|WRITING|PEN\b|PENCIL|FLAIR WRITING|DOMS INDUSTRIES|LINC PEN|CAMLINE/],
  ['Industrial Gases', /INDUSTRIAL GAS|LINDE INDIA|AIR PRODUCTS|INOX AIR|NATIONAL OXYGEN/],
  ['Education', /EDUCATION|EDTECH|LEARNING|SCHOOL|UNIVERSITY|COACHING/],
  ['Agriculture & Seeds', /AGRICULT|FARM|SEED|PLANTATION|IRRIGATION|TRACTOR|MAHINDRA TRACTOR|VST TILLERS/],
  ['Diversified', /DIVERSIFIED|CONGLOMERATE/]
];

const INDUSTRY_DEFAULT = {
  'Automobile and Auto Components': 'Auto Components',
  'Capital Goods': 'Heavy Engineering & Capital Goods',
  'Chemicals': 'Chemicals & Specialty',
  'Construction': 'Construction & Infra',
  'Construction Materials': 'Building Materials',
  'Consumer Durables': 'Consumer Durables & Appliances',
  'Consumer Services': 'Consumer Services',
  'Diversified': 'Diversified',
  'Fast Moving Consumer Goods': 'FMCG',
  'Financial Services': 'NBFC & Lending',
  'Forest Materials': 'Paper & Packaging',
  'Healthcare': 'Pharma & APIs',
  'Information Technology': 'IT Services',
  'Media Entertainment & Publication': 'Media & Entertainment',
  'Metals & Mining': 'Metals & Mining',
  'Oil Gas & Consumable Fuels': 'Refining & Marketing',
  'Power': 'Power Generation',
  'Realty': 'Real Estate',
  'Services': 'Services',
  'Telecommunication': 'Telecom Services',
  'Textiles': 'Textiles',
  'Utilities': 'Utilities'
};

function refine(industry, name) {
  const n = ' ' + String(name || '').toUpperCase() + ' ';
  for (const [sector, re] of RULES) {
    if (re.test(n)) return sector;
  }
  if (industry && INDUSTRY_DEFAULT[industry]) return INDUSTRY_DEFAULT[industry];
  if (industry) return industry;
  return 'Other / Unclassified';
}

function classify(symbol, name) {
  const sym = String(symbol || '').toUpperCase().trim();
  const rec = map && map[sym];
  const ind = rec ? rec.industry : '';
  const nm = name || (rec ? rec.name : '') || sym;
  return { sector: refine(ind, nm), industry: ind || '—', name: nm };
}

/* Mutual-fund units, ETFs, gilts, NCDs aur bina naam wale junk scrips ko chhod do. */
function isEquityStock(symbol, name) {
  const sym = String(symbol || '').toUpperCase().trim();
  const n = String(name || '').toUpperCase().trim();
  if (!sym) return false;
  if (/MUTUAL FUND|EXCHANGE TRADED|\bETF\b|GILT|TREASURY|GOVERNMENT|GOVT\b|GOI\b|DEBENTURE|PREFERENCE|MONEY MARKET|LIQUID FUND|INDEX FUND|STOCK EXCHANGE/.test(n)) return false;
  if (/^\d/.test(sym) && sym !== '20MICRONS') return false;   // 657GS2033A, 826GS2027, numbered series
  if (/(GS|SDL)\d{4}$/.test(sym)) return false;
  if (!n || n === sym) return false;                          // bhavcopy mein naam hi nahi
  return true;
}

async function stats() {
  const m = await load();
  return { symbols: Object.keys(m).length };
}

module.exports = { load, classify, refine, isEquityStock, stats, INDUSTRY_DEFAULT };
