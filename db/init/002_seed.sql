-- СОВ — демонстрационные данные
-- 3 РЦ, 5 СЦ, 2 даркстора, 50 магазинов (10 крупных городов × 5),
-- 80 товаров, 15 поставщиков, 800 поставок.
-- Скрипт идемпотентен: перед загрузкой очищает таблицы.

BEGIN;

TRUNCATE TABLE supply_item, stock, supply, product, product_category,
               supplier, facility, facility_type
    RESTART IDENTITY CASCADE;

-- ---------------------------------------------------------------------------
-- Типы объектов
-- ---------------------------------------------------------------------------
INSERT INTO facility_type (code, name, short_name) VALUES
    ('RC',    'Распределительный центр', 'РЦ'),
    ('SC',    'Сортировочный центр',     'СЦ'),
    ('DS',    'Даркстор',                'ДС'),
    ('STORE', 'Магазин',                 'Маг');

-- ---------------------------------------------------------------------------
-- Распределительные центры
-- ---------------------------------------------------------------------------
INSERT INTO facility
    (code, name, type_code, city, region, address, status,
     area_m2, capacity_pallets, latitude, longitude, opened_at)
VALUES
    ('RC-MSQ', 'РЦ «Домодедово»', 'RC', 'Домодедово', 'Московская область',
     'Московская область, г. Домодедово, Белебеевский проезд, строение 4',
     'active', 62000, 48000, 55.441000, 37.768000, '2014-03-18'),
    ('RC-SPB', 'РЦ «Шушары»', 'RC', 'Санкт-Петербург', 'Санкт-Петербург',
     'г. Санкт-Петербург, пос. Шушары, Московское шоссе, 177, корпус 2',
     'active', 48000, 36000, 59.806000, 30.418000, '2017-09-05'),
    ('RC-RND', 'РЦ «Ростов-на-Дону»', 'RC', 'Ростов-на-Дону', 'Ростовская область',
     'Ростовская область, г. Ростов-на-Дону, ул. Орская, 15',
     'active', 39000, 28000, 47.233000, 39.721000, '2021-04-12');

-- ---------------------------------------------------------------------------
-- Сортировочные центры (Центральная Россия)
-- ---------------------------------------------------------------------------
INSERT INTO facility
    (code, name, type_code, city, region, address, status,
     area_m2, capacity_pallets, latitude, longitude, opened_at, parent_id)
VALUES
    ('SC-KHIMKI', 'СЦ «Химки»', 'SC', 'Химки', 'Московская область',
     'Московская область, г. Химки, Вашутинское шоссе, вл. 18, строение 2',
     'active', 24000, 12000, 55.897000, 37.445000, '2015-06-01',
     (SELECT id FROM facility WHERE code = 'RC-MSQ')),
    ('SC-PODOLSK', 'СЦ «Подольск»', 'SC', 'Подольск', 'Московская область',
     'Московская область, г. Подольск, Домодедовское шоссе, вл. 7, строение 1',
     'active', 21000, 10500, 55.424000, 37.554000, '2016-02-15',
     (SELECT id FROM facility WHERE code = 'RC-MSQ')),
    ('SC-VLADIMIR', 'СЦ «Владимир»', 'SC', 'Владимир', 'Владимирская область',
     'Владимирская область, г. Владимир, ул. Полины Осипенко, 60',
     'active', 18500, 9000, 56.129000, 40.407000, '2018-10-20',
     (SELECT id FROM facility WHERE code = 'RC-MSQ')),
    ('SC-TULA', 'СЦ «Тула»', 'SC', 'Тула', 'Тульская область',
     'Тульская область, г. Тула, ул. Рязанская, 34',
     'active', 17500, 8500, 54.193000, 37.617000, '2019-07-08',
     (SELECT id FROM facility WHERE code = 'RC-MSQ')),
    ('SC-RYAZAN', 'СЦ «Рязань»', 'SC', 'Рязань', 'Рязанская область',
     'Рязанская область, г. Рязань, ул. Прижелезнодорожная, 11',
     'active', 16000, 7800, 54.626000, 39.742000, '2020-05-25',
     (SELECT id FROM facility WHERE code = 'RC-MSQ'));

-- ---------------------------------------------------------------------------
-- Дарксторы — в соседних строениях с двумя СЦ
-- ---------------------------------------------------------------------------
INSERT INTO facility
    (code, name, type_code, city, region, address, status,
     area_m2, capacity_pallets, latitude, longitude, opened_at, parent_id)
VALUES
    ('DS-KHIMKI', 'ДС «Химки»', 'DS', 'Химки', 'Московская область',
     'Московская область, г. Химки, Вашутинское шоссе, вл. 18, строение 2А',
     'active', 650, 320, 55.897100, 37.445100, '2024-02-01',
     (SELECT id FROM facility WHERE code = 'SC-KHIMKI')),
    ('DS-PODOLSK', 'ДС «Подольск»', 'DS', 'Подольск', 'Московская область',
     'Московская область, г. Подольск, Домодедовское шоссе, вл. 7, строение 1А',
     'active', 720, 360, 55.424100, 37.554100, '2024-03-15',
     (SELECT id FROM facility WHERE code = 'SC-PODOLSK'));

-- ---------------------------------------------------------------------------
-- 50 магазинов: 10 крупных городов по 5 магазинов
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_cities text[] := ARRAY[
        'Москва', 'Санкт-Петербург', 'Новосибирск', 'Екатеринбург', 'Казань',
        'Нижний Новгород', 'Челябинск', 'Самара', 'Уфа', 'Ростов-на-Дону'
    ];
    v_regions text[] := ARRAY[
        'Москва', 'Санкт-Петербург', 'Новосибирская область', 'Свердловская область', 'Республика Татарстан',
        'Нижегородская область', 'Челябинская область', 'Самарская область', 'Республика Башкортостан', 'Ростовская область'
    ];
    v_streets text[] := ARRAY[
        'ул. Ленина', 'ул. Советская', 'пр-т Мира', 'ул. Гагарина', 'ул. Центральная',
        'ул. Строителей', 'ул. Победы', 'ул. Октябрьская', 'Кольцевое шоссе', 'ул. Заводская'
    ];
    v_sc_ids bigint[];
    v_rc_spb bigint;
    v_rc_rnd bigint;
    v_code text;
    v_city text;
    v_region text;
    v_street text;
    v_bld int;
    v_parent bigint;
    i int;
    v_ci int;
    v_k int;
    v_si int;
BEGIN
    SELECT array_agg(id ORDER BY code) INTO v_sc_ids
    FROM facility WHERE type_code = 'SC';

    SELECT id INTO v_rc_spb FROM facility WHERE code = 'RC-SPB';
    SELECT id INTO v_rc_rnd FROM facility WHERE code = 'RC-RND';

    FOR i IN 0..49 LOOP
        v_ci := (i % 10) + 1;
        v_k := i / 10;
        v_si := ((v_ci - 1 + v_k * 3) % 10) + 1;
        v_bld := 1 + ((i * 37) % 140);

        v_city := v_cities[v_ci];
        v_region := v_regions[v_ci];
        v_street := v_streets[v_si];
        v_code := 'ST-' || lpad((i + 1)::text, 3, '0');

        IF v_city = 'Санкт-Петербург' THEN
            v_parent := v_rc_spb;
        ELSIF v_city = 'Ростов-на-Дону' THEN
            v_parent := v_rc_rnd;
        ELSE
            v_parent := v_sc_ids[1 + (i % array_length(v_sc_ids, 1))];
        END IF;

        INSERT INTO facility
            (code, name, type_code, city, region, address, status,
             parent_id, area_m2, opened_at)
        VALUES
            (v_code,
             format('«Сделай сам» — %s, %s', v_city, v_street),
             'STORE', v_city, v_region,
             format('%s, %s, д. %s', v_city, v_street, v_bld),
             'active', v_parent,
             900 + (i * 17) % 1600,
             DATE '2012-01-01' + ((i * 13) % 4000));
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Поставщики
-- ---------------------------------------------------------------------------
INSERT INTO supplier (name, inn, contact_person, phone, email)
SELECT
    'ООО «' || v.name || '»',
    '77' || lpad((1234567 + v.n)::text, 8, '0'),
    v.person,
    '+7 (495) 120-' || lpad(v.n::text, 2, '0') || '-' ||
        lpad((((v.n * 7) % 60) + 10)::text, 2, '0'),
    'sales' || v.n || '@postavshik.ru'
FROM (VALUES
    (1,  'СтройБаза',           'Игорь Белов'),
    (2,  'ТехноПрофиль',        'Анна Крылова'),
    (3,  'Мастер-Крепёж',       'Сергей Ким'),
    (4,  'АкваТерм',            'Ольга Миронова'),
    (5,  'ЭлектроСвет',         'Дмитрий Соколов'),
    (6,  'ДревПром',            'Павел Волков'),
    (7,  'ПлитТорг',            'Мария Лебедева'),
    (8,  'Краска-Сервис',       'Артём Никитин'),
    (9,  'Садовый Двор',        'Елена Орлова'),
    (10, 'КухняПлюс',           'Роман Зайцев'),
    (11, 'МеталлоФурнитура',    'Виктор Морозов'),
    (12, 'ПолимерПак',          'Ирина Павлова'),
    (13, 'ИнструментОпт',       'Алексей Громов'),
    (14, 'КерамоГрад',          'Наталья Ковалёва'),
    (15, 'ИзоляцияПлюс',        'Михаил Фомин')
) AS v(n, name, person);

-- ---------------------------------------------------------------------------
-- Категории
-- ---------------------------------------------------------------------------
INSERT INTO product_category (name, slug) VALUES
    ('Строительные материалы', 'building'),
    ('Отделочные материалы',   'finishing'),
    ('Сантехника',             'plumbing'),
    ('Электрика',              'electric'),
    ('Инструменты',            'tools'),
    ('Крепёж и метизы',        'fasteners'),
    ('Двери и окна',           'doors'),
    ('Сад и дача',             'garden'),
    ('Кухня и ванная',         'kitchen'),
    ('Хранение и порядок',     'storage');

-- ---------------------------------------------------------------------------
-- Товары: 8 позиций в каждой из 10 категорий
-- ---------------------------------------------------------------------------
INSERT INTO product (sku, name, category_id, brand, unit, pack_qty,
                     price_retail, price_purchase)
SELECT
    CASE v.cat
        WHEN 'building'  THEN 'STR'
        WHEN 'finishing' THEN 'OTD'
        WHEN 'plumbing'  THEN 'SAN'
        WHEN 'electric'  THEN 'ELE'
        WHEN 'tools'     THEN 'INS'
        WHEN 'fasteners' THEN 'KRE'
        WHEN 'doors'     THEN 'DVE'
        WHEN 'garden'    THEN 'SAD'
        WHEN 'kitchen'   THEN 'KUH'
        WHEN 'storage'   THEN 'HRA'
    END || '-' || lpad((row_number() OVER (PARTITION BY v.cat ORDER BY v.name))::text, 3, '0'),
    v.name,
    c.id,
    v.brand,
    v.unit,
    1,
    v.retail,
    v.purchase
FROM (VALUES
    -- Строительные материалы
    ('building',  'Цемент ПЦ 400, 50 кг',                        'ЦементМаркет',  'уп',    469,   355),
    ('building',  'Гипсокартон стеновой 2500×1200×12,5 мм',     'СтройГипс',     'лист',  899,   690),
    ('building',  'Профиль потолочный ПП 60×27×3000 мм',        'ТехноПрофиль',  'шт',    289,   205),
    ('building',  'Штукатурка гипсовая, 30 кг',                 'СтройСмеси',    'уп',    549,   410),
    ('building',  'Пеноблок D500 600×300×200 мм',               'БлокСтрой',     'шт',    189,   140),
    ('building',  'Утеплитель минвата 100 мм, 5,76 м²',         'ИзоляцияПлюс',  'уп',    1290,  980),
    ('building',  'Плита ОСБ-3 2500×1250×9 мм',                 'ДревПром',      'лист',  849,   660),
    ('building',  'Клей плиточный, 25 кг',                      'СтройСмеси',    'уп',    519,   390),
    -- Отделочные материалы
    ('finishing', 'Обои флизелиновые 1,06×10 м',                'ДекорСтен',     'шт',    1890,  1420),
    ('finishing', 'Краска интерьерная, 9 л',                    'Краска-Сервис', 'шт',    2490,  1830),
    ('finishing', 'Ламинат 33 класс, 1,38 м²',                  'ПолДекор',      'уп',    1590,  1180),
    ('finishing', 'Плинтус напольный, 2,5 м',                   'ПрофильДекор',  'шт',    249,   165),
    ('finishing', 'Грунтовка глубокого проникновения, 10 л',    'Краска-Сервис', 'шт',    649,   430),
    ('finishing', 'Керамогранит 600×600, 1,44 м²',              'КерамоГрад',    'уп',    1190,  860),
    ('finishing', 'Шпаклёвка финишная, 25 кг',                  'СтройСмеси',    'уп',    789,   575),
    ('finishing', 'Потолок подвесной 600×600, 10 плит',         'ДекорСтен',     'уп',    1390,  1020),
    -- Сантехника
    ('plumbing',  'Смеситель кухонный',                         'АкваТерм',      'шт',    3490,  2510),
    ('plumbing',  'Унитаз-компакт с бачком',                    'СантехГрад',    'шт',    8990,  6740),
    ('plumbing',  'Раковина 60 см',                             'СантехГрад',    'шт',    4590,  3380),
    ('plumbing',  'Ванна акриловая 170 см',                     'АкваТерм',      'шт',    18900, 14600),
    ('plumbing',  'Труба ПП 32 мм, 2 м',                        'ПолимерТруб',   'шт',    329,   205),
    ('plumbing',  'Радиатор биметаллический, 10 секций',        'АкваТерм',      'шт',    7490,  5820),
    ('plumbing',  'Душевая кабина 90×90',                       'СантехГрад',    'шт',    24900, 19200),
    ('plumbing',  'Смеситель для душа',                         'АкваТерм',      'шт',    2190,  1540),
    -- Электрика
    ('electric',  'Кабель ВВГнг 3×2,5, 100 м',                   'ЭлектроСвет',   'уп',    6890,  5350),
    ('electric',  'Розетка с заземлением',                      'ЭлектроСвет',   'шт',    249,   142),
    ('electric',  'Выключатель одноклавишный',                  'ЭлектроСвет',   'шт',    219,   125),
    ('electric',  'Автомат 16 А',                               'ЭнергоЩит',     'шт',    490,   330),
    ('electric',  'Светильник накладной 12 Вт',                 'СветДом',       'шт',    890,   610),
    ('electric',  'Щит распределительный, 12 модулей',          'ЭнергоЩит',     'шт',    2290,  1620),
    ('electric',  'Лампа LED 10 Вт',                            'СветДом',       'шт',    190,   112),
    ('electric',  'Удлинитель 5 гнёзд, 3 м',                    'ЭлектроСвет',   'шт',    690,   455),
    -- Инструменты
    ('tools',     'Дрель-шуруповёрт 18 В',                      'ИнструментОпт', 'шт',    7990,  6150),
    ('tools',     'Перфоратор 800 Вт',                          'ИнструментОпт', 'шт',    6490,  4980),
    ('tools',     'УШМ 125 мм',                                'ИнструментОпт', 'шт',    4290,  3260),
    ('tools',     'Лобзик электрический',                       'ИнструментОпт', 'шт',    3890,  2960),
    ('tools',     'Рулетка 5 м',                                'ИнструментОпт', 'шт',    290,   168),
    ('tools',     'Уровень строительный 60 см',                 'ИнструментОпт', 'шт',    1190,  780),
    ('tools',     'Набор отвёрток, 6 шт',                       'ИнструментОпт', 'набор', 890,   590),
    ('tools',     'Шуруповёрт аккумуляторный 12 В',             'ИнструментОпт', 'шт',    5290,  4010),
    -- Крепёж и метизы
    ('fasteners', 'Саморез 3,5×35, 1000 шт',                    'Мастер-Крепёж', 'уп',    490,   310),
    ('fasteners', 'Дюбель-гвоздь 6×40, 100 шт',                 'Мастер-Крепёж', 'уп',    290,   172),
    ('fasteners', 'Анкерный болт 10×100',                       'Мастер-Крепёж', 'шт',    95,    54),
    ('fasteners', 'Гвоздь строительный 3,5×90, 5 кг',           'МеталлоФурнитура', 'уп', 690,   480),
    ('fasteners', 'Уголок монтажный 40×40',                     'МеталлоФурнитура', 'шт', 39,    19),
    ('fasteners', 'Хомут металлический 32–40',                  'Мастер-Крепёж', 'шт',    89,    47),
    ('fasteners', 'Шпилька резьбовая М8, 1 м',                  'МеталлоФурнитура', 'шт', 119,   63),
    ('fasteners', 'Крепёж для гипсокартона, набор',             'Мастер-Крепёж', 'набор', 390,   230),
    -- Двери и окна
    ('doors',     'Дверь межкомнатная 80×200 см',               'ДвернойСтиль',  'шт',    12900, 9800),
    ('doors',     'Дверь входная металлическая',                'ДвернойСтиль',  'шт',    24900, 18800),
    ('doors',     'Окно ПВХ 1450×1300 мм',                      'ОкнаПро',       'шт',    18900, 14200),
    ('doors',     'Подоконник ПВХ 300 мм, 2 м',                 'ОкнаПро',       'шт',    1190,  820),
    ('doors',     'Дверная ручка',                              'ДвернойСтиль',  'шт',    890,   545),
    ('doors',     'Петли дверные, 3 шт',                        'МеталлоФурнитура', 'набор', 490, 285),
    ('doors',     'Наличник, 2,1 м',                            'ДвернойСтиль',  'шт',    290,   165),
    ('doors',     'Замок цилиндровый',                          'ДвернойСтиль',  'шт',    1490,  980),
    -- Сад и дача
    ('garden',    'Грунт универсальный, 50 л',                  'Садовый Двор',  'уп',    649,   430),
    ('garden',    'Газонная трава, 5 кг',                       'Садовый Двор',  'уп',    1190,  820),
    ('garden',    'Секатор',                                    'Садовый Двор',  'шт',    790,   470),
    ('garden',    'Лопата штыковая',                            'Садовый Двор',  'шт',    690,   420),
    ('garden',    'Тачка садовая, 100 л',                       'Садовый Двор',  'шт',    3990,  2890),
    ('garden',    'Шланг поливочный, 25 м',                     'Садовый Двор',  'шт',    1590,  1050),
    ('garden',    'Удобрение комплексное, 5 кг',                'Садовый Двор',  'уп',    890,   590),
    ('garden',    'Кашпо пластиковое, 10 л',                    'Садовый Двор',  'шт',    390,   205),
    -- Кухня и ванная
    ('kitchen',   'Мойка нержавеющая 60 см',                    'КухняПлюс',     'шт',    5490,  3980),
    ('kitchen',   'Смеситель с фильтром',                       'АкваТерм',      'шт',    6490,  4750),
    ('kitchen',   'Вытяжка 60 см',                              'КухняПлюс',     'шт',    8990,  6790),
    ('kitchen',   'Столешница 2,4 м',                           'КухняПлюс',     'шт',    4890,  3420),
    ('kitchen',   'Фартук кухонный 600×600, 10 плит',           'КерамоГрад',    'уп',    2190,  1580),
    ('kitchen',   'Мусорный бак 20 л',                          'ХранениеПро',   'шт',    990,   615),
    ('kitchen',   'Полка навесная 60 см',                       'ХранениеПро',   'шт',    790,   470),
    ('kitchen',   'Сушилка для посуды',                         'КухняПлюс',     'шт',    1190,  730),
    -- Хранение и порядок
    ('storage',   'Стеллаж 4 полки',                            'ХранениеПро',   'шт',    3490,  2450),
    ('storage',   'Контейнер 20 л',                             'ХранениеПро',   'шт',    390,   210),
    ('storage',   'Ящик пластиковый 40 л',                      'ХранениеПро',   'шт',    690,   420),
    ('storage',   'Вешалка-стойка',                             'ХранениеПро',   'шт',    1990,  1320),
    ('storage',   'Кронштейн полки, 2 шт',                      'МеталлоФурнитура', 'набор', 290, 165),
    ('storage',   'Корзина для белья',                          'ХранениеПро',   'шт',    890,   560),
    ('storage',   'Органайзер подвесной',                       'ХранениеПро',   'шт',    590,   345),
    ('storage',   'Ключница настенная',                         'ХранениеПро',   'шт',    490,   280)
) AS v(cat, name, brand, unit, retail, purchase)
JOIN product_category c ON c.slug = v.cat;

-- ---------------------------------------------------------------------------
-- Актуальные остатки
-- РЦ хранят весь ассортимент, СЦ — 95 %, дарксторы — 60 %, магазины — 75 %.
-- ---------------------------------------------------------------------------
INSERT INTO stock (facility_id, product_id, qty_on_hand, qty_reserved, min_stock)
SELECT
    f.id,
    p.id,
    s.qty_on_hand,
    (s.qty_on_hand *
        ((hashtext(f.code || ':' || p.sku || ':res') & 2147483647) % 26)) / 100,
    CASE ft.code
        WHEN 'RC' THEN 40 + ((hashtext(f.code || ':' || p.sku || ':min') & 2147483647) % 20)
        WHEN 'SC' THEN 15 + ((hashtext(f.code || ':' || p.sku || ':min') & 2147483647) % 10)
        WHEN 'DS' THEN 4 + ((hashtext(f.code || ':' || p.sku || ':min') & 2147483647) % 4)
        ELSE 2 + ((hashtext(f.code || ':' || p.sku || ':min') & 2147483647) % 6)
    END
FROM facility f
JOIN facility_type ft ON ft.code = f.type_code
CROSS JOIN product p
CROSS JOIN LATERAL (
    SELECT CASE ft.code
        WHEN 'RC' THEN
            200 + ((hashtext(f.code || ':' || p.sku || ':qty') & 2147483647) % 1800)
        WHEN 'SC' THEN
            60 + ((hashtext(f.code || ':' || p.sku || ':qty') & 2147483647) % 640)
        WHEN 'DS' THEN
            6 + ((hashtext(f.code || ':' || p.sku || ':qty') & 2147483647) % 120)
        ELSE
            2 + ((hashtext(f.code || ':' || p.sku || ':qty') & 2147483647) % 45)
    END AS qty_on_hand
) s
WHERE CASE ft.code
    WHEN 'RC' THEN true
    WHEN 'SC' THEN
        ((hashtext(f.code || ':' || p.sku || ':incl') & 2147483647) % 100) < 95
    WHEN 'DS' THEN
        ((hashtext(f.code || ':' || p.sku || ':incl') & 2147483647) % 100) < 60
    ELSE
        ((hashtext(f.code || ':' || p.sku || ':incl') & 2147483647) % 100) < 75
END;

-- ---------------------------------------------------------------------------
-- Поставки и строки поставок
-- 700 исторических (received / cancelled) и 100 будущих (planned / in_transit).
-- Частичных приёмок нет: поставка либо принята целиком, либо отменена.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_rc_ids bigint[];
    v_sc_ids bigint[];
    v_store_ids bigint[];
    v_ds_ids bigint[];
    v_sup_ids bigint[];
    v_prod_ids bigint[];
    v_supply_id bigint;
    v_fid bigint;
    v_type text;
    v_sup bigint;
    v_status text;
    v_planned timestamptz;
    v_shipped timestamptz;
    v_received timestamptz;
    v_items int;
    v_used bigint[];
    v_pid bigint;
    v_try_pid bigint;
    v_qty int;
    v_rec int;
    v_price numeric(12, 2);
    v_h int;
    v_r int;
    i int;
    j int;
    k int;
BEGIN
    SELECT array_agg(id ORDER BY code) INTO v_rc_ids
        FROM facility WHERE type_code = 'RC';
    SELECT array_agg(id ORDER BY code) INTO v_sc_ids
        FROM facility WHERE type_code = 'SC';
    SELECT array_agg(id ORDER BY code) INTO v_store_ids
        FROM facility WHERE type_code = 'STORE';
    SELECT array_agg(id ORDER BY code) INTO v_ds_ids
        FROM facility WHERE type_code = 'DS';
    SELECT array_agg(id ORDER BY id) INTO v_sup_ids FROM supplier;
    SELECT array_agg(id ORDER BY id) INTO v_prod_ids FROM product;

    FOR i IN 1..800 LOOP
        v_r := (hashtext('supply-fac-' || i) & 2147483647) % 100;

        IF v_r < 20 THEN
            v_type := 'RC';
            v_fid := v_rc_ids[1 + (hashtext('supply-rc-' || i) & 2147483647)
                                % array_length(v_rc_ids, 1)];
        ELSIF v_r < 27 THEN
            v_type := 'SC';
            v_fid := v_sc_ids[1 + (hashtext('supply-sc-' || i) & 2147483647)
                                % array_length(v_sc_ids, 1)];
        ELSIF v_r < 97 THEN
            v_type := 'STORE';
            v_fid := v_store_ids[1 + (hashtext('supply-store-' || i) & 2147483647)
                                   % array_length(v_store_ids, 1)];
        ELSE
            v_type := 'DS';
            v_fid := v_ds_ids[1 + (hashtext('supply-ds-' || i) & 2147483647)
                                % array_length(v_ds_ids, 1)];
        END IF;

        v_sup := v_sup_ids[1 + (hashtext('supply-sup-' || i) & 2147483647)
                             % array_length(v_sup_ids, 1)];
        v_h := hashtext('supply-time-' || i) & 2147483647;

        IF i <= 700 THEN
            v_planned := now()
                - (((i * 7) % 150) || ' days')::interval
                - ((v_h % 24) || ' hours')::interval;

            v_r := (hashtext('supply-status-' || i) & 2147483647) % 100;
            IF v_r < 10 THEN
                v_status := 'cancelled';
                v_shipped := NULL;
                v_received := NULL;
            ELSE
                v_status := 'received';
                v_shipped := v_planned + interval '4 hours';
                v_received := v_shipped + (((v_h % 48) + 6) || ' hours')::interval;

                -- Приёмка не может быть в будущем: сдвигаем документ назад.
                IF v_received > now() - interval '1 hour' THEN
                    v_received := now() - interval '1 hour';
                    v_shipped := v_received - interval '6 hours';
                    v_planned := v_shipped - interval '4 hours';
                END IF;
            END IF;
        ELSE
            IF i % 2 = 0 THEN
                v_status := 'planned';
                v_shipped := NULL;
            ELSE
                v_status := 'in_transit';
                v_shipped := now() - (((v_h % 48) + 2) || ' hours')::interval;
            END IF;
            v_planned := now() + ((i - 700) || ' days')::interval
                             + ((v_h % 12) || ' hours')::interval;
            v_received := NULL;
        END IF;

        INSERT INTO supply
            (number, supplier_id, facility_id, status, planned_at,
             shipped_at, received_at, invoice_number, total_amount)
        VALUES
            ('П-' || lpad(i::text, 5, '0'), v_sup, v_fid, v_status,
             v_planned, v_shipped, v_received,
             'СФ-' || lpad(i::text, 6, '0'), 0)
        RETURNING id INTO v_supply_id;

        v_items := 3 + ((hashtext('supply-items-' || i) & 2147483647) % 5);
        v_used := ARRAY[]::bigint[];

        FOR j IN 1..v_items LOOP
            v_pid := NULL;
            FOR k IN 1..25 LOOP
                v_try_pid := v_prod_ids[
                    1 + (hashtext('supply-prod-' || i || '-' || k) & 2147483647)
                        % array_length(v_prod_ids, 1)
                ];
                IF NOT (v_try_pid = ANY (v_used)) THEN
                    v_pid := v_try_pid;
                    EXIT;
                END IF;
            END LOOP;

            CONTINUE WHEN v_pid IS NULL;

            v_h := hashtext('supply-qty-' || i || '-' || v_pid) & 2147483647;

            IF v_type = 'RC' THEN
                v_qty := 60 + v_h % 440;
            ELSIF v_type = 'SC' THEN
                v_qty := 20 + v_h % 180;
            ELSIF v_type = 'DS' THEN
                v_qty := 5 + v_h % 55;
            ELSE
                v_qty := 2 + v_h % 28;
            END IF;

            IF v_status = 'received' THEN
                v_rec := v_qty;
            ELSE
                v_rec := 0;
            END IF;

            SELECT price_purchase INTO v_price FROM product WHERE id = v_pid;
            v_price := round(v_price * (0.95 + (v_h % 11) / 100.0), 2);

            INSERT INTO supply_item
                (supply_id, product_id, qty_planned, qty_received, purchase_price)
            VALUES
                (v_supply_id, v_pid, v_qty, v_rec, v_price);

            v_used := v_used || v_pid;
        END LOOP;

        UPDATE supply
        SET total_amount = COALESCE((
            SELECT sum(qty_planned * purchase_price)
            FROM supply_item
            WHERE supply_id = v_supply_id
        ), 0)
        WHERE id = v_supply_id;
    END LOOP;
END;
$$;

COMMIT;

ANALYZE;
