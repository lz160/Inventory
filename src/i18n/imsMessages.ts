const messages: Record<string, string> = {
  '盘点明细已保存，但暂时无法确认库存同步结果。请重新读取明细后重试。': 'Položka bola uložená, výsledok zápisu však nemožno overiť. Načítajte položky a skúste znova.',
  '仍有未同步的盘点明细，无法提交': 'Inventúru nemožno odoslať, kým všetky položky nie sú synchronizované.',
  '盘点明细不存在': 'Položka inventúry sa nenašla.',
  '无效的盘点单或明细 ID': 'Neplatný identifikátor inventúry alebo jej položky.',
  '盘点明细已被更新，请重新读取': 'Položka inventúry sa zmenila. Načítajte ju znova.',
  '低库存警戒线不能超过 32767': 'Limit nízkych zásob nesmie presiahnuť 32767.',
  '账户无权修改采购成本': 'Tento účet nemá oprávnenie upraviť nákupnú cenu.',
  '无效的货单导出格式': 'Neplatný formát exportu dokladu.',
  '请重新读取': 'Načítajte údaje znova.',
  '日结资料已变更，请重新读取': 'Údaje uzávierky sa zmenili. Načítajte ich znova.',
  '全部日期完成日结后才能确认月结': 'Mesačnú uzávierku môžete potvrdiť po uzavretí všetkých dní.',
  '请选择有效且不晚于今天的日期': 'Vyberte platný dátum, najneskôr dnešný.',
  '有收入记录的日期无法标为休息日': 'Deň s evidovaným príjmom nemožno označiť ako voľno.',
  '请先登记当天收入': 'Najprv zaevidujte príjem za tento deň.',
  '请填写有效的现金清点金额': 'Zadajte platnú sumu z prepočtu hotovosti.',
  '请选择要保留的考勤记录': 'Vyberte záznam dochádzky, ktorý sa má ponechať.',
  '补签只能登记今天或过去的到岗时间': 'Dodatočný príchod možno zapísať iba na dnes alebo spätne.',
  '该日期已有考勤，请刷新': 'V tento deň už je evidovaná dochádzka. Obnovte prehľad.',
  '暂时无法写入门店库存。请检查门店数据库连接后重试。': 'Import do skladu zlyhal. Skontrolujte pripojenie k databáze predajne a skúste znova.',
  '暂时无法确认门店库存导入结果，请在同一门店重试核对。': 'Výsledok importu sa nepodarilo potvrdiť. Zopakujte kontrolu v rovnakej predajni.',
  '门店库存数据库尚未配置或配置无效，请联系管理员': 'Databáza skladu predajne nie je správne nastavená. Kontaktujte správcu.',
  '签到只能登记当天': 'Dochádzku možno zaevidovať iba na dnešný deň.',
  '当天已有全天请假记录，无法签到': 'Na tento deň už je evidovaná celodenná neprítomnosť. Dochádzku nemožno zaevidovať.',
  '当天已有签到记录': 'Na tento deň už je evidovaná dochádzka.',
  '请选择上午或下午': 'Vyberte dopoludnie alebo popoludnie.',
  '员工已有工资、请假、考勤或调店记录，只能停用': 'Zamestnanec má mzdové záznamy, neprítomnosť, dochádzku alebo presuny. Záznam možno iba deaktivovať.',
  '仅系统管理员可永久删除员工档案': 'Záznam zamestnanca môže natrvalo odstrániť iba správca systému.',
  '仅系统管理员可查看员工调店记录': 'Históriu presunov zamestnancov môže zobraziť iba správca systému.',
  '无效的档案状态': 'Neplatný stav záznamu zamestnanca.',
  '工资记录不属于当前门店': 'Mzdový záznam nepatrí do tejto predajne.',
  '半天请假必须在同一天': 'Poldenná neprítomnosť musí byť v rámci jedného dňa.',
  '上班时间与请假冲突，半天请假当天最多计 4 小时工时': 'Pracovný čas sa prekrýva s neprítomnosťou alebo pri pol dni voľna presahuje 4 hodiny.',
  '请在请假审批中修改半天请假': 'Poldennú neprítomnosť upravte v schvaľovaní neprítomnosti.',
  '这天同时有上班和请假，只能修改上班时间': 'V tento deň je evidovaná aj neprítomnosť. Tu možno upraviť pracovný čas.',
  '同一员工已有重叠的请假记录': 'Zamestnanec už má prekrývajúci sa záznam neprítomnosti.',
  '该员工在所选日期已有考勤记录': 'Zamestnanec už má na vybraný deň evidovanú dochádzku.',
  '此员工未授权给该账户操作考勤': 'Tento zamestnanec nie je vášmu účtu pridelený na evidenciu dochádzky.',
  '考勤记录已更新，请刷新': 'Záznam sa zmenil. Zatvorte okno a znova otvorte aktualizovaný záznam.',
  '当天有多条考勤记录，请先处理重叠记录': 'Na tento deň je viac záznamov. Najprv vyriešte ich prekrývanie.',
  '此日期没有现有考勤记录': 'Na tento deň sa nenašiel existujúci záznam dochádzky.',
  '请选择有效月份': 'Vyberte platný mesiac.',
  '下班时间必须晚于同一天的上班时间': 'Koniec práce musí byť po začiatku v ten istý deň.',
  '进货单已被更新，请刷新后再修改入库设置': 'Doklad sa zmenil. Pred zmenou nastavení obnovte stránku.',
  '货单还有待确认的入库操作，请先处理后再修改入库设置': 'Doklad má nepotvrdený import. Vyriešte ho pred zmenou nastavenia.',
  '补到后的缺货数量必须小于上次确认的缺货数量': 'Po doplnení musí byť chýbajúce množstvo menšie ako predtým.',
  '本次没有可入库的数量，不能修改门店售价': 'Bez množstva na import nemožno zmeniť predajnú cenu.',
  '账号或密码错误': 'Nesprávne prihlasovacie meno alebo heslo.',
  '登录账号或密码错误': 'Nesprávne prihlasovacie meno alebo heslo.',
  '账号或密码错误，或账号已被停用': 'Nesprávne prihlasovacie meno alebo heslo, prípadne je účet neaktívny.',
  '请输入登录账号和密码': 'Zadajte prihlasovacie meno a heslo.',
  '当前登录密码不正确': 'Aktuálne heslo nie je správne.',
  '登录密码不正确': 'Prihlasovacie heslo nie je správne.',
  '请输入当前登录密码': 'Zadajte aktuálne heslo.',
  '请输入新密码': 'Zadajte nové heslo.',
  '请输入登录密码': 'Zadajte prihlasovacie heslo.',
  '登录账号仅支持 2–32 位字母、数字、点、下划线或连字符': 'Prihlasovacie meno musí mať 2 až 32 znakov. Použite písmená bez diakritiky, číslice, bodku, podčiarkovník alebo spojovník.',
  '姓名 / 昵称不能为空且不超过 60 个字符': 'Zadajte meno alebo prezývku s najviac 60 znakmi.',
  '系统已初始化管理员账户，请直接登录': 'Účet správcu už existuje. Prihláste sa.',
  '账号已存在': 'Prihlasovacie meno už existuje.',
  '账户不存在': 'Účet neexistuje.',
  '无效的账号 ID': 'Identifikátor účtu nie je platný.',
  '无效的角色类型': 'Rola účtu nie je platná.',
  '系统至少需要保留一名启用且拥有账户管理权限的管理员': 'Musí zostať aspoň jeden aktívny správca s oprávnením spravovať účty.',
  '不能删除当前正在登录的账户': 'Účet, s ktorým ste prihlásený, nemôžete odstrániť.',
  '不能删除系统最后一名管理员账户': 'Posledný účet správcu nemožno odstrániť.',
  '门店编号仅支持 2–24 位字母、数字、下划线或连字符（如 NAM01）': 'Kód predajne musí mať 2 až 24 znakov. Použite písmená bez diakritiky, číslice, podčiarkovník alebo spojovník (napr. NAM01).',
  '门店名称不能为空且不超过 60 个字符': 'Zadajte názov predajne s najviac 60 znakmi.',
  '门店编号已存在': 'Kód predajne už existuje.',
  '无效的门店 ID': 'Identifikátor predajne nie je platný.',
  '门店不存在': 'Predajňa neexistuje.',
  '所选门店不存在': 'Vybraná predajňa neexistuje.',
  '请先选择要操作的门店后再继续': 'Pred pokračovaním vyberte predajňu.',
  '当前账户未被分配访问该门店的权限': 'Váš účet nemá prístup k tejto predajni.',
  '不能删除当前正在操作的门店，请先切换到其他门店后再删除': 'Pred odstránením aktívnej predajne prepnite na inú.',
  '至少需要保留一家门店': 'Musí zostať aspoň jedna predajňa.',
  '请选择员工所属门店': 'Vyberte predajňu zamestnanca.',
  '无效的员工 ID': 'Identifikátor zamestnanca nie je platný.',
  '员工档案不存在': 'Záznam zamestnanca neexistuje.',
  '当前账户无权执行此模块操作': 'Váš účet nemá oprávnenie na túto operáciu v module.',
  '当前账户无权直接切换配置其他门店': 'Váš účet nemôže priamo upravovať nastavenia inej predajne.',
  '仅系统管理员有权查看或修改门店数据库连接配置': 'Nastavenia pripojenia k databáze predajne môže zobraziť a upraviť iba správca systému.',
  '系统管理员无需选择进入门店，请直接在设置中管理各门店 SQL 连接与账户权限': 'Správca systému môže spravovať pripojenia SQL a oprávnenia účtov priamo v nastaveniach.',
  '请至少提供 SKLAD 或 SaleData 的连接配置': 'Zadajte nastavenia pripojenia aspoň pre databázu SKLAD alebo SaleData.',
  '此 SQL 主机和端口未获部署授权': 'Táto adresa servera SQL a port nie sú povolené.',
  'target 必须为 sklad 或 saledata': 'Vyberte databázu SKLAD alebo SaleData.',
  '正在解析另一批付款文件，请稍后重试。': 'Práve sa spracúva iná dávka platobných súborov. Skúste to neskôr.',
  '每次请上传 1 至 8 个付款单 PDF 或图片文件。': 'Nahrajte 1 až 8 platobných príkazov vo formáte PDF alebo ako obrázky.',
  '付款文件格式无效。': 'Formát platobného súboru nie je platný.',
  '付款文件编码无效或超过单个文件 6 MiB 的限制。': 'Kódovanie platobného súboru nie je platné alebo súbor presahuje 6 MiB.',
  '单个付款文件不能超过 6 MiB，每批总大小不能超过 7 MiB。': 'Jeden súbor môže mať najviac 6 MiB a celá dávka najviac 7 MiB.',
  '请上传付款单 PDF 或图片文件。': 'Nahrajte platobný príkaz vo formáte PDF alebo ako obrázok.',
  '付款文件解析已取消或达到批次时限，请分批上传。': 'Spracovanie sa zrušilo alebo prekročilo časový limit. Nahrajte súbory v menších dávkach.',
  '无法读取付款 PDF，请手动填写。': 'Platobný príkaz vo formáte PDF sa nedá načítať. Vyplňte údaje ručne.',
  'AI 识别失败或超时，请检查文件清晰度或手动填写表格': 'Rozpoznávanie zlyhalo alebo prekročilo časový limit. Skontrolujte čitateľnosť súboru alebo vyplňte údaje ručne.',
  '未能匹配已知 PDF 模板（可能是扫描版 PDF），请直接在下方 Excel 表格中手动填写或粘贴录入': 'Formát PDF sa nepodarilo rozpoznať. Ak ide o sken, zadajte alebo vložte údaje do tabuľky.',
  '图片格式需配合 GEMINI_API_KEY 进行识别，请改传原版银行 PDF 或直接在表格中填写': 'Rozpoznávanie obrázkov nie je nastavené. Nahrajte pôvodný súbor PDF z banky alebo zadajte údaje ručne.',
  '未识别模板': 'Nerozpoznaný formát',
  '当前门店已切换，请刷新页面后重试。': 'Predajňa sa zmenila. Obnovte stránku a skúste to znova.',
  '门店已切换': 'Predajňa sa zmenila.',
  '门店售价已变动或无法匹配，请重新打开比价确认': 'Predajná cena sa zmenila alebo sa ju nepodarilo nájsť. Znova otvorte porovnanie cien.',
  '请刷新页面后再导入门店数据库': 'Pred importom do skladu obnovte stránku.',
  '请输入有效的新售价，最多保留 6 位小数': 'Zadajte platnú novú cenu s najviac 6 desatinnými miestami.',
  '门店没有此条码，请输入新售价后再导入。': 'Predajňa tento čiarový kód nemá. Pred importom zadajte novú cenu.',
  '该商品的上次入库仍待确认，请刷新后按原先提交的售价重试': 'Predchádzajúci import sa ešte nepotvrdil. Obnovte stránku a zopakujte ho s pôvodne zadanou cenou.',
  '门店尚未配置入库记录表。请联系管理员在门店库存数据库安装入库记录表并授权。': 'V databáze skladu chýba tabuľka záznamov o importe. Požiadajte správcu o jej vytvorenie a pridelenie oprávnení.',
  '仅经理有权替换已有进货单': 'Príjemku môže nahradiť iba riaditeľ.',
  '仅经理有权删除进货单': 'Príjemku môže odstrániť iba riaditeľ.',
  '仅经理有权删除待确认货单': 'Doklad čakajúci na potvrdenie môže odstrániť iba riaditeľ.',
  '该货单已确认，请刷新列表': 'Doklad už bol potvrdený. Obnovte zoznam.',
  '缺少数量不能大于应收数量': 'Chýbajúce množstvo nesmie prekročiť očakávané množstvo.',
  '缺少数量最多保留 6 位小数': 'Chýbajúce množstvo môže mať najviac 6 desatinných miest.',
  '该商品已被更新，请查看最新实收数据后重试': 'Položka bola zmenená. Skontrolujte posledné údaje o príjme a skúste to znova.',
  '进货单已被更新，请确认最新内容后再替换': 'Príjemka bola zmenená. Pred nahradením skontrolujte poslednú verziu.',
  '进货单已被更新，请确认最新内容后再删除': 'Príjemka bola zmenená. Pred odstránením skontrolujte poslednú verziu.',
  '该商品已入库或正在入库，仅可修改实核单价和备注': 'Položka je importovaná alebo sa importuje. Upraviť možno overenú cenu a poznámku.',
  '已齐套到货': 'Prijaté celé množstvo.',
  '已登记少货': 'Nedodané množstvo bolo zaevidované.',
  '已登记超收': 'Nadbytočné množstvo bolo zaevidované.',
  'Excel 文件解析失败。': 'Súbor Excel sa nepodarilo spracovať.',
  'Excel 解析超时，请拆分文件后重试。': 'Spracovanie súboru Excel prekročilo časový limit. Rozdeľte súbor a skúste to znova.',
  '使用的数据库暂时不可用': 'Databáza je dočasne nedostupná.',
};

const plainChinese: Record<string, string> = {
  '品名': '商品名称',
  '中文品名': '中文名称',
  '应收数量': '应收数量',
  '实收数量': '实收数量',
  '实核单价 (€)': '核对单价 (€)',
  '未登录或账户会话已过期，请先登录': '登录已失效，请重新登录。',
  '当前账户无权执行此模块操作': '当前账号无此操作权限，请联系管理员。',
  '当前账户未被分配访问该门店的权限': '当前账号未获该门店的访问权限。',
  '请先选择要操作的门店后再继续': '请先选择门店。',
  '当前门店已切换，请刷新页面后重试。': '门店已切换。请刷新后再试。',
  '仅系统管理员有权查看或修改门店数据库连接配置': '只有管理员可以设置数据库连接。',
  '该商品已被更新，请查看最新实收数据后重试': '商品记录已改动。请刷新后再试。',
  '该商品的上次入库仍待确认，请刷新后按原先提交的售价重试': '上次入库还未确认。请刷新后用原售价重试。',
  '暂时无法确认门店库存导入结果，请在同一门店重试核对。': '入库结果还未确认。请在同一家门店重试。',
  '暂时无法写入门店库存。请检查门店数据库连接后重试。': '写入库存失败。检查连接后再试。',
  '门店尚未配置兼容的库存表或导入记录表。请联系管理员完成配置后重试。': '门店库存表或入库记录表不兼容。请联系管理员。',
  '门店尚未配置入库记录表。请联系管理员在门店库存数据库安装入库记录表并授权。': '门店未配置入库记录表，请联系管理员。',
  '门店库存数据库尚未配置或配置无效，请联系管理员': '门店库存连接有误，请联系管理员。',
  '门店没有此条码，请输入新售价后再导入。': '这是本店的新商品，请先填售价。',
  '进货单已被更新，请确认最新内容后再替换': '货单内容已改动。确认最新内容后再替换。',
  '此员工未授权给该账户操作考勤': '你的账号不能为这名员工登记考勤。',
  '此日期没有现有考勤记录': '这天没有考勤记录。',
  '考勤记录已更新，请刷新': '考勤记录已更新，请刷新后重试。',
  '当天有多条考勤记录，请先处理重叠记录': '这天有多条考勤。请先处理冲突。',
  '当天已有全天请假记录，无法签到': '这天已请全天假，不能签到。',
  '同一员工已有重叠的请假记录': '这名员工在所选日期已有请假。',
  '该员工在所选日期已有考勤记录': '这名员工当天已有考勤。',
  '该日期已有考勤，请刷新': '这天已有考勤。请刷新后再试。',
  '全部日期完成日结后才能确认月结': '请先完成每天的日结。',
  '日结资料已变更，请重新读取': '日结数据已改动。请刷新后再试。',
  '有收入记录的日期无法标为休息日': '这天有收入记录，不能标为休息日。',
  '请填写有效的现金清点金额': '请检查现金清点金额。',
  '使用的数据库暂时不可用': '数据库暂不可用，请稍后重试。',
};

export function getImsLocale(): 'sk-SK' | 'en-US' {
  return typeof document !== 'undefined' && document.documentElement.lang.startsWith('sk') ? 'sk-SK' : 'en-US';
}

export function localizeImsMessage(message: string, status?: number): string {
  if (!/\p{Script=Han}/u.test(message)) return message;
  const slovak = getImsLocale() === 'sk-SK';
  const labels = slovak ? messages : plainChinese;
  const exact = labels[message.trim()];
  if (exact) return exact;

  const datedConflict = /^(\d{4}-\d{2}-\d{2})[：:]\s*(.+)$/.exec(message);
  if (datedConflict && labels[datedConflict[2]]) {
    return datedConflict[1] + (slovak ? ': ' : '：') + labels[datedConflict[2]];
  }
  if (!slovak) return message;

  const missingPrice = /^第 (\d+) 项商品缺少单价/.exec(message);
  if (missingPrice) return `Položka č. ${missingPrice[1]} nemá cenu. Použite cenu predajne alebo ju zadajte ručne.`;
  const duplicate = /^(账号|门店编号) ([\w.-]+) 已存在$/.exec(message);
  if (duplicate) {
    return duplicate[1] === '账号' ? `Prihlasovacie meno ${duplicate[2]} už existuje.` : `Kód predajne ${duplicate[2]} už existuje.`;
  }
  if (/端口配置无效/.test(message)) return 'Port servera SQL musí byť celé číslo od 1 do 65535 (zvyčajne 1433).';
  if (/数据库名称不能为空/.test(message)) return 'Zadajte názov databázy SQL.';
  if (/密码.*(错误|不正确|无效)|账号.*错误/.test(message)) return 'Nesprávne prihlasovacie meno alebo heslo.';
  if (/门店已切换/.test(message)) return messages['门店已切换'];
  if (/超时/.test(message)) return 'Operácia prekročila časový limit. Skúste to znova.';
  if (/数据库/.test(message)) return 'Nepodarilo sa pripojiť k databáze. Skúste to znova.';
  if (/文件.*(格式|模板|表头)|表头|列顺序/.test(message)) return 'Skontrolujte formát súboru, hlavičky a poradie stĺpcov.';
  if (status === 401) return 'Relácia vypršala. Prihláste sa znova.';
  if (status === 403) return 'Na túto operáciu nemáte oprávnenie.';
  if (status === 404) return 'Záznam sa nenašiel. Obnovte zoznam.';
  if (status === 409) return 'Údaje sa zmenili. Obnovte stránku a skúste to znova.';
  if (status === 422) return 'Skontrolujte zadané údaje a skúste to znova.';
  if (status === 423) return 'Ak chcete pokračovať, potvrďte heslo.';
  if (status === 429) return 'Príliš veľa pokusov. Skúste to neskôr.';
  return 'Operáciu sa nepodarilo dokončiť. Skúste to znova.';
}
