// Invented people and places, long enough to strain a narrow screen.

export const BUSINESS =
  'Synthetic Ìfẹ́lódùn Market Women and Artisans Cooperative Savings and Credit Society (Lagos) Limited';

export const BRANCHES = [
  'Head Office, Ọ̀ṣọ̀dì-Ìsọlọ̀ Market Annex behind the Second Gate',
  'Mile 12 International Foodstuff Market Branch',
  'Alaba International',
  'Ikorodu Road',
];

const FIRST = [
  'Olúwaṣeyifúnmi',
  'Chukwuemeka',
  'Aisha',
  'Ngozi',
  'Babátúndé',
  'Hauwa',
  'Ifeanyichukwu',
  'Folasade',
  'Abdulrahman',
  'Chinonyerem',
  'Adébọ́lá',
  'Uche',
];
const LAST = [
  'Adébáyọ̀-Ogunleye',
  'Okonkwo',
  'Bello',
  'Nwachukwu-Eze',
  'Ibrahim',
  'Oyelaran',
  'Danjuma',
  'Ọláyinká',
  'Umeh',
  'Abubakar',
  'Ogundipe-Williams',
];

export const customerName = (i: number) =>
  i % 37 === 5
    ? `Alhaja Mọ̀tùnráyọ̀ Olúwatóbilọ́ba Adéyẹmí-Òkúnọlá Trading and General Merchandise ${i}`
    : `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]} ${i}`;

export const phone = (i: number) => `+234803${String(1_000_000 + i)}`;
