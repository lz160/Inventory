import { CATEGORY_DICTIONARY, matchCategoryByName, normalizeCategoryText } from '../sales/category-rules';

export interface ReceivingCategoryLookupRow {
  lineId: string;
  chineseName: string | null;
  name: string | null;
  code: string | null;
  nameZh: string | null;
  nameSk: string | null;
}

const categoryByCode = new Map(CATEGORY_DICTIONARY.map(category => [category.code, category]));
const categoryByChineseLabel = new Map(CATEGORY_DICTIONARY.map(category => [normalizeCategoryText(category.name_zh), category.code]));
const containsChinese = /\p{Script=Han}/u;

// Receiving uses shelf-level labels. Match accessories before the products they refer to.
const receivingProductTerms = [
  { pattern: /鞋拔|鞋抽|穿鞋器|提鞋器/, code: 'shoehorn', nameZh: '鞋拔', nameSk: 'Lyžice na obúvanie' },
  { pattern: /鞋垫/, code: 'shoe_insole', nameZh: '鞋垫', nameSk: 'Vložky do topánok' },
  { pattern: /鞋带/, code: 'shoelace', nameZh: '鞋带', nameSk: 'Šnúrky do topánok' },
  { pattern: /鞋刷/, code: 'shoe_brush', nameZh: '鞋刷', nameSk: 'Kefy na obuv' },
  { pattern: /鞋架/, code: 'shoe_rack', nameZh: '鞋架', nameSk: 'Stojany na obuv' },
  { pattern: /鞋油|擦鞋膏/, code: 'shoe_polish', nameZh: '鞋油', nameSk: 'Krémy na obuv' },
  { pattern: /鞋套/, code: 'shoe_cover', nameZh: '鞋套', nameSk: 'Návleky na obuv' },
  { pattern: /碗架|碗碟架|沥水架/, code: 'dish_rack', nameZh: '碗碟架', nameSk: 'Odkvapkávače na riad' },
  { pattern: /杯架/, code: 'cup_rack', nameZh: '杯架', nameSk: 'Stojany na poháre' },
  { pattern: /杯垫/, code: 'coaster', nameZh: '杯垫', nameSk: 'Podložky pod poháre' },
  { pattern: /杯刷|瓶刷/, code: 'bottle_brush', nameZh: '杯刷/瓶刷', nameSk: 'Kefy na poháre a fľaše' },
  { pattern: /洗碗刷|刷锅/, code: 'dish_brush', nameZh: '洗碗刷', nameSk: 'Kefy na riad' },
  { pattern: /洗碗布|抹布|清洁布/, code: 'cleaning_cloth', nameZh: '抹布', nameSk: 'Čistiace handričky' },
  { pattern: /洗洁精|洗碗液/, code: 'dish_detergent', nameZh: '洗洁精', nameSk: 'Prostriedky na umývanie riadu' },
  { pattern: /猫碗|狗碗|宠物碗/, code: 'pet_bowl', nameZh: '宠物碗', nameSk: 'Misky pre zvieratá' },
  { pattern: /花盆托|盆托/, code: 'plant_saucer', nameZh: '花盆托盘', nameSk: 'Podmisky pod kvetináče' },
  { pattern: /垃圾袋/, code: 'rubbish_bag', nameZh: '垃圾袋', nameSk: 'Vrecia na odpad' },
  { pattern: /洗衣袋/, code: 'laundry_bag', nameZh: '洗衣袋', nameSk: 'Vrecká na pranie' },
  { pattern: /保鲜袋|食品袋/, code: 'food_bag', nameZh: '保鲜袋', nameSk: 'Vrecká na potraviny' },
  { pattern: /牙刷架|牙刷座/, code: 'toothbrush_holder', nameZh: '牙刷架', nameSk: 'Držiaky na zubné kefky' },
  { pattern: /量杯/, code: 'measuring_cup', nameZh: '量杯', nameSk: 'Odmerky' },
  { pattern: /锅盖/, code: 'pot_lid', nameZh: '锅盖', nameSk: 'Pokrievky' },
  { pattern: /盘架|盘子架/, code: 'plate_rack', nameZh: '盘子架', nameSk: 'Stojany na taniere' },

  // Dining and kitchen
  { pattern: /碗/, code: 'bowl', nameZh: '碗', nameSk: 'Misky' },
  { pattern: /保温杯/, code: 'travel_mug', nameZh: '保温杯', nameSk: 'Termohrnčeky' },
  { pattern: /马克杯|咖啡杯|陶瓷杯/, code: 'mug', nameZh: '马克杯/瓷杯', nameSk: 'Hrnčeky' },
  { pattern: /杯(?!具|盖|套)/, code: 'cup', nameZh: '杯子', nameSk: 'Poháre' },
  { pattern: /吸管/, code: 'drinking_straw', nameZh: '吸管', nameSk: 'Slamky' },
  { pattern: /托盘|茶盘|果盘/, code: 'tray', nameZh: '托盘', nameSk: 'Podnosy' },
  { pattern: /盘子|餐盘|碟子|菜盘|汤盘|瓷盘|玻璃盘|深盘|浅盘|^盘$/, code: 'plate', nameZh: '盘子', nameSk: 'Taniere' },
  { pattern: /饭盒|便当盒|保鲜盒|食品盒/, code: 'food_container', nameZh: '饭盒/保鲜盒', nameSk: 'Dózy na potraviny' },
  { pattern: /水瓶|运动水壶|随身水壶/, code: 'water_bottle', nameZh: '水瓶', nameSk: 'Fľaše na vodu' },
  { pattern: /保温壶|暖瓶|保温瓶/, code: 'thermos', nameZh: '保温壶', nameSk: 'Termosky' },
  { pattern: /水壶|茶壶/, code: 'kettle', nameZh: '水壶/茶壶', nameSk: 'Kanvice' },
  { pattern: /筷子|竹筷|木筷/, code: 'chopsticks', nameZh: '筷子', nameSk: 'Jedálenské paličky' },
  { pattern: /漏勺|滤勺/, code: 'skimmer', nameZh: '漏勺', nameSk: 'Dierované naberačky' },
  { pattern: /勺子|汤匙|茶匙|饭勺/, code: 'spoon', nameZh: '勺子', nameSk: 'Lyžice' },
  { pattern: /刀叉|餐具套装/, code: 'cutlery_set', nameZh: '刀叉套装', nameSk: 'Súpravy príborov' },
  { pattern: /叉子|餐叉/, code: 'fork', nameZh: '叉子', nameSk: 'Vidličky' },
  { pattern: /菜刀|厨刀|水果刀|切菜刀/, code: 'kitchen_knife', nameZh: '厨房刀具', nameSk: 'Kuchynské nože' },
  { pattern: /砧板|菜板|切菜板/, code: 'cutting_board', nameZh: '砧板', nameSk: 'Dosky na krájanie' },
  { pattern: /锅铲|煎铲/, code: 'turner', nameZh: '锅铲', nameSk: 'Kuchynské obracačky' },
  { pattern: /平底锅|煎锅/, code: 'frying_pan', nameZh: '平底锅', nameSk: 'Panvice' },
  { pattern: /汤锅|炖锅|蒸锅|奶锅/, code: 'cooking_pot', nameZh: '锅', nameSk: 'Hrnce' },
  { pattern: /厨房剪|剪刀/, code: 'scissors', nameZh: '剪刀', nameSk: 'Nožnice' },

  // Home, storage and personal care
  { pattern: /仿真花|人造花|塑料花|假花|永生花/, code: 'artificial_flower', nameZh: '假花', nameSk: 'Umelé kvety' },
  { pattern: /花环|门环花圈/, code: 'wreath', nameZh: '花环', nameSk: 'Dekoračné vence' },
  { pattern: /花瓶/, code: 'vase', nameZh: '花瓶', nameSk: 'Vázy' },
  { pattern: /花盆/, code: 'flowerpot', nameZh: '花盆', nameSk: 'Kvetináče' },
  { pattern: /收纳盒|储物盒|收纳箱|储物箱/, code: 'storage_box', nameZh: '收纳盒', nameSk: 'Úložné boxy' },
  { pattern: /收纳包|收纳袋/, code: 'storage_bag', nameZh: '收纳袋', nameSk: 'Úložné vaky' },
  { pattern: /相框|照片框/, code: 'photo_frame', nameZh: '相框', nameSk: 'Fotorámiky' },
  { pattern: /蜡烛|香薰烛/, code: 'candle', nameZh: '蜡烛', nameSk: 'Sviečky' },
  { pattern: /浴巾|毛巾|洗脸巾/, code: 'towel', nameZh: '毛巾/浴巾', nameSk: 'Uteráky a osušky' },
  { pattern: /衣架|晾衣架/, code: 'hanger', nameZh: '衣架', nameSk: 'Vešiaky na oblečenie' },
  { pattern: /衣夹|晾衣夹/, code: 'clothespin', nameZh: '衣夹', nameSk: 'Štipce na bielizeň' },
  { pattern: /垃圾桶|纸篓/, code: 'rubbish_bin', nameZh: '垃圾桶', nameSk: 'Odpadkové koše' },
  { pattern: /扫把|扫帚/, code: 'broom', nameZh: '扫把', nameSk: 'Metly' },
  { pattern: /拖把/, code: 'mop', nameZh: '拖把', nameSk: 'Mopy' },
  { pattern: /马桶刷/, code: 'toilet_brush', nameZh: '马桶刷', nameSk: 'WC kefy' },
  { pattern: /清洁刷/, code: 'scrub_brush', nameZh: '清洁刷', nameSk: 'Čistiace kefy' },
  { pattern: /湿巾/, code: 'wet_wipe', nameZh: '湿巾', nameSk: 'Vlhčené obrúsky' },
  { pattern: /卫生纸|厕纸/, code: 'toilet_paper', nameZh: '卫生纸', nameSk: 'Toaletný papier' },
  { pattern: /纸巾|抽纸/, code: 'tissue', nameZh: '纸巾', nameSk: 'Papierové vreckovky' },
  { pattern: /牙刷/, code: 'toothbrush', nameZh: '牙刷', nameSk: 'Zubné kefky' },
  { pattern: /牙膏/, code: 'toothpaste', nameZh: '牙膏', nameSk: 'Zubné pasty' },
  { pattern: /浴球|沐浴球/, code: 'bath_sponge', nameZh: '浴球', nameSk: 'Sprchové hubky' },
  { pattern: /棉签/, code: 'cotton_swab', nameZh: '棉签', nameSk: 'Vatové tyčinky' },

  // Accessories, clothing, hardware and stationery
  { pattern: /吊坠|挂坠/, code: 'pendant', nameZh: '吊坠', nameSk: 'Prívesky' },
  { pattern: /发夹|发卡|抓夹/, code: 'hair_clip', nameZh: '发夹', nameSk: 'Sponky do vlasov' },
  { pattern: /发圈|头绳|皮筋/, code: 'hair_tie', nameZh: '发圈', nameSk: 'Gumičky do vlasov' },
  { pattern: /发箍|头箍/, code: 'headband', nameZh: '发箍', nameSk: 'Čelenky' },
  { pattern: /手镯|手链/, code: 'bracelet', nameZh: '手链/手镯', nameSk: 'Náramky' },
  { pattern: /项链/, code: 'necklace', nameZh: '项链', nameSk: 'Náhrdelníky' },
  { pattern: /戒指/, code: 'ring', nameZh: '戒指', nameSk: 'Prstene' },
  { pattern: /耳钉|耳环|耳坠/, code: 'earring', nameZh: '耳环', nameSk: 'Náušnice' },
  { pattern: /胸针/, code: 'brooch', nameZh: '胸针', nameSk: 'Brošne' },
  { pattern: /拖鞋/, code: 'slipper', nameZh: '拖鞋', nameSk: 'Papuče' },
  { pattern: /凉鞋/, code: 'sandal', nameZh: '凉鞋', nameSk: 'Sandále' },
  { pattern: /袜子|短袜|长袜|船袜|棉袜/, code: 'sock', nameZh: '袜子', nameSk: 'Ponožky' },
  { pattern: /电池/, code: 'battery', nameZh: '电池', nameSk: 'Batérie' },
  { pattern: /插座|插线板|排插/, code: 'socket', nameZh: '插座', nameSk: 'Zásuvky' },
  { pattern: /手电筒/, code: 'flashlight', nameZh: '手电筒', nameSk: 'Baterky' },
  { pattern: /电源线|数据线|充电线/, code: 'cable', nameZh: '线缆', nameSk: 'Káble' },
  { pattern: /灯泡/, code: 'light_bulb', nameZh: '灯泡', nameSk: 'Žiarovky' },
  { pattern: /笔记本|记事本/, code: 'notebook', nameZh: '笔记本', nameSk: 'Zápisníky' },
  { pattern: /圆珠笔|中性笔|签字笔/, code: 'pen', nameZh: '圆珠笔/中性笔', nameSk: 'Perá' },
  { pattern: /铅笔/, code: 'pencil', nameZh: '铅笔', nameSk: 'Ceruzky' },
  { pattern: /橡皮擦/, code: 'eraser', nameZh: '橡皮擦', nameSk: 'Gumy' },
] as const;

export function resolveReceivingCategory(row: ReceivingCategoryLookupRow) {
  // Some source files place Chinese text after a "|" in the main product name.
  const source = [row.chineseName, ...((row.name ?? '').split('|'))]
    .find(text => text && containsChinese.test(text));
  if (source) {
    const title = normalizeCategoryText(source);
    const productType = receivingProductTerms.find(rule => rule.pattern.test(title));
    if (productType) return {
      lineId: row.lineId.toLowerCase(), code: `receiving:${productType.code}`,
      nameZh: productType.nameZh, nameSk: productType.nameSk,
    };

    const code = categoryByChineseLabel.get(title) ?? matchCategoryByName(title);
    const category = code ? categoryByCode.get(code) : undefined;
    if (category) return {
      lineId: row.lineId.toLowerCase(), code: category.code, nameZh: category.name_zh, nameSk: category.name_sk,
    };
  }
  if (row.code && row.nameZh && row.nameSk) {
    return { lineId: row.lineId.toLowerCase(), code: row.code, nameZh: row.nameZh, nameSk: row.nameSk };
  }
  return null;
}
