// 离线核实提示。cues 只取原话中有限词表的连续片段，terms 只用于检索。
// 否定的动作不作正向线索。保留“没带”“没有许可”等待核实的描述。
function activeText(text) {
  return text
    .replace(/(?:并非|并不|不是|并不是|否认)(?:没有|没|未|不)?(?:带|携带|丢失|丢了|遗失|拿不出|无法出示|过期|逾期|超期|登记|未成年(?:人)?)/gu, ' ')
    .replace(/(?:不是|并非|没有|并未|未曾|不曾|没|未|无|不)(?:在(?:店里|餐厅|这里|公司)?|去|做|从事|发生|参与|出现|进行|过|有|任何|过任何|跟人|和人|与人|从未|再|过的){0,3}(?:打架(?:斗殴)?|斗殴|打人|殴打|推搡|撕扯|动手|吵架|争吵|争执|口角|(?:肢体)?冲突|纠纷|打工|上班|工作(?!许可|证)|就业|兼职|干活|送外卖|教英语|过期|超期|逾期|超出期限|丢失|遗失|丢|被偷|住在?朋友家)/gu, ' ')
    .replace(/(?:并非|不是)(?:未成年(?:人)?|未满(?:十八|18)周?岁)|(?:工作|上班)人员|工作日|上班(?:路上|途中)|动手术|动手能力|打工人|拨打人工|被打断|被打开/gu, ' ');
}

const minorAge = /未成年(?:人)?|(?:未满|不满)\s*(?:1[0-8]|十[一二三四五六七八]?|１８)\s*周?岁|(?<![\d０-９零一二三四五六七八九十百])(?:1[0-7]|１[０-７]|[0-9０-９]|十[一二三四五六七]?|[一二三四五六七八九])\s*周?岁|小孩|儿童/u;
const noInjury = /(?:没(?:有)?|未(?:见|发现)?|无|暂无|并未)(?:发现|看见|看到)?(?:任何人|人员|人|有人|任何|明显的?|明显的?人身)?(?:明显的?)?(?:受伤|伤情|伤势|伤害|流血|出血|受伤者)|无人受伤|都没伤/u;
const injury = /受(?:了)?伤|流血|出血|昏迷|胸痛|呼吸困难|失去意识|重伤|轻伤|骨折|需要急救|伤者|被打伤/u;
const violence = /打架(?:斗殴)?|斗殴|互殴|殴打|打人|打我|被打(?!开|断|破|听|算|字|印|招呼)(?:了|伤)?|推搡|推了(?:我|他|她|对方)|撕扯|动手|肢体冲突|扭打|打起来|打了起来|打伤/u;
const verbal = /争执|争吵|口角|吵架|吵了起来|吵起来|争论不休|冲突|纠纷|争抢|起了争端/u;
const document = /护照|旅行证件?|居留证件?|身份证件?|证件|签证|\bpassport\b/iu;
const missing = /遗失|丢失|丢了|弄丢|掉了|不见了?|找不到|被偷|被盗|被抢|\b(?:lost|missing|stolen)\b/iu;
const absent = /(?:没(?:有)?|未|忘(?:记|了)?)(?:随身)?(?:携带|带|拿)(?!手机|钱包|行李|钥匙)|拿不出|出示不了|无法出示|不能出示|未能出示|不在身边|没在身上|没在身边|不在身上|只有照片|复印件|扫描件|电子版/u;
const elsewhere = /(?:护照|证件|原件)(?:原件)?(?:还|就|只|已经|都)?(?:照片|(?:放|落|忘|留)?在(?:家里?|住处|酒店|宾馆|宿舍|车上|房间|旅馆|公司))/u;
const englishStay = /\b(?:(?:accommodation|lodging|hotel|residence|temporary residence|guest) registration|(?:registered|register|registering) (?:my|our|this|his|her|the) stay|(?:stay(?:ed|ing)?|checked in) (?:at|in|with) (?:an? |the |my |our )?(?:hotel|hostel|friend|host)\b)/iu;
const hotelStay = /(?:住在?|住进|住的|入住|住到了?|是在)(?:了)?(?:酒店|宾馆|旅馆)|(?:酒店|宾馆|旅馆)(?:前台|住宿|入住|登记)|\b(?:hotel|hostel|front desk)\b/iu;
const lodging = /住宿登记|登记住宿|住址登记|临时住宿|住宿申报|留宿人?|借宿|寄宿|暂住|民宿入住|入住(?:酒店|宾馆|旅馆|民宿)?|(?:住|住在|住进|住到|住的)(?:了)?(?:朋友|同事|亲戚|亲友|室友|家人)(?:的)?(?:家|那[里儿]|住处)|(?:朋友|同事|亲戚|亲友)(?:的)?家(?:里)?(?:借|居|暂)?住|(?:住在?|住进)(?:出租屋|出租房|酒店|宾馆|旅馆|民宿|公寓)|租房(?:住)?|租住|住宿/u;
const registered = /有办理住宿登记|已(?:经)?(?:由朋友|帮忙|帮他|帮我|在网上|在线|网上|代为|代)?(?:办理|办好|办了|办过|登记|申报|网登|报备|提交|代办)|(?:朋友|房东|留宿人|网上|在线|线上|帮忙|代)(?:已|已经|刚|帮忙|帮他|帮我|帮着|给我|给他|代|代为){0,3}(?:办了|办过|办好|办理|登记了|登记过|登记好|填过|申报了|报备了|提交了|代办了)|(?:登记|办理|申报|网登|报备)(?:成功|了|过|完了|好了)|登记回执|办好了|办过了|办完了|办妥了|已经办完|朋友代办了/u;
const application = /(?:已(?:经)?|刚)?(?:递交|提交)了?(?:签证|停留)?延期|延期(?:已|已经)申请|(?:已(?:经)?|正在|刚刚?|提交了?|办了|办过)(?:提交了?|递交了?|提出了?|办理|申请了?|办|提交过)?(?:签证|停留|居留)?(?:延期|延长|续签)|(?:延期|延长停留|续签)(?:申请)?(?:已(?:经)?)?(?:在办|办理中|受理|提交|递交|申请了|申请过|审批中|审核中|获批|回执)|申请了(?:签证|停留|居留)?延期|延期申请回执/u;
const stayContext = /签证|免签|停留(?:期(?:限)?)?|居留(?:许可|证件?|期(?:限)?)?|入境日期|入境章|入境记录|在华|在境内/u;
const stayTime = /免签期(?:限)?|期限到了|过期|到期|超期|逾期|超出|超过|届满|已过|有效期|停留期(?:限)?|居留期(?:限)?|延期|延长停留|续签|获准停留|停留天数|还能待多久|能待多久|能住多久|非法居留/u;
const work = /打工|兼职|上班|务工|干活|勤工助学|就业|工作许可(?:证)?|工作类居留证件?|受雇|雇用|聘用|送外卖|教英语|当外教|做外教|有偿劳动|发工资|拿工资|实习|在(?:公司|餐厅|工厂|饭店|店里|学校|工地|酒吧|酒店|酒店前台|培训机构|这里)工作/u;

function first(text, pattern) {
  return text.match(pattern)?.[0];
}

function check(text, raw = text) {
  // text 是去掉否定动作后的文本（防止否定句被当成事实），raw 保留原话。
  // 否认、主客体、正在/已停、更正这些判断必须看原话，否则“他没打人”会被清洗成空。
  const minor = first(raw, minorAge);
  const denied = first(raw, noInjury);
  const riskText = text.replace(new RegExp(noInjury, 'gu'), ' ')
    .replace(/(?:是否|有没有|有无|可能没|不确定有无)(?:人|有人)?受伤|受伤(?:情况|与否)?(?:不明|未知|尚不清楚)/gu, ' ');
  const hurt = first(riskText.replace(/(?:没有|没|并无|无|否认|没有出现|未出现|没有感到|不是|不|是否|有无|有没有)(?:胸痛|呼吸困难|失去意识|昏迷|骨折|需要急救)|(?:受伤|胸痛|呼吸困难|失去意识|需要急救)(?:了)?吗/gu,' '), injury);
  const physical = first(text, violence);
  const argument = first(text, verbal);
  // 冲突类要分开四件事：否认的是「动作」还是「伤情」；谁是实施者、谁是承受者；
  // 现在还在发生、已经停手、还是未知；以及对方是否在更正前面的说法。
  const denyAction = first(raw, /否认(?:了)?(?:动手|打人|打架|殴打|打)|(?:没有|没|未|并未|不曾|不是)(?:人)?(?:动手|打人|打架|殴打)|没人(?:有)?(?:动手|打人|打架)|只是(?:争吵|口角|吵架)|仅仅是?(?:争吵|口角)/u);
  // 「被打」要排除被打开/被打断/被打破这类非肢体语境；「挨打」本身即是承受方。
  const victim = first(raw, /挨(?:了)?(?:打|揍)|被殴打|被打(?!开|断|破|听|算|字|印|招呼)(?:伤|了)?/u);
  // 只有「现场状态说不清」才否掉正在发生/已停手；「不清楚有没有人受伤」属于伤情不确定，
  // 不能把已停手一起否掉，否则「停手了，不清楚有没有人受伤」会整句没有核实卡。
  const uncertain = first(raw, /(?:不知道|不清楚|不了解|不确定|无法确认)(?:现场|现在|目前)?(?:的)?(?:情况|是否(?:还|仍)?在?(?:打|动手)|有没(?:有)?人(?:在)?(?:打|动手))|情况不明|无法确认现场|听说|据说|好像(?:在打|有人打|打起来)/u);
  const injuryUncertain = first(raw, /(?:不清楚|不知道|不确定|说不好|没法确认|未确认)(?:有没(?:有)?人|是否有人|有人)?(?:受伤|伤情|伤)/u);
  // 「正在打」必须后面跟冲突动作，不能把打电话、打车、打印当成动手。
  const ongoingRaw = first(raw, /(?:还在|仍在|正在|一直|依然|仍然|现在还)(?:在)?(?:打人|动手|打架|斗殴|互殴|扭打|推搡|撕扯|袭击|殴)|打起来(?:了)?|还在打(?!电话|车|印|字|开|断|算|听|游戏|篮球|招呼)/u);
  // 只认「停手 / 不打了 / 被拉开」，不把停止工作、停止服务、停留当成停手。
  const stoppedRaw = first(raw, /(?:已经|已)停手|停手了|已经不打了|不打了|被拉开|已经拉开|都散了|没人打(?:了|架)|(?:打架|动手|打人|冲突|斗殴)[^，。；！？]{0,6}(?:已经|已)?(?:停|结束|散)/u);
  const ongoing = uncertain ? null : ongoingRaw;
  const stopped = uncertain ? null : stoppedRaw;
  const corrected = first(raw, /更正|纠正|改口|说错|不是这样|修正/u);
  function ask(topic, clues, terms, question, en, reminder) {
    if (hurt) {
      terms.push('现场救助', '急救');
      // 对外只问伤情与急救；「现场是否安全、要不要增援」属民警内部判断，不放到对方屏幕。
      question = '有人受伤吗？需要急救吗？';
      en = 'Is anyone hurt? Do you need an ambulance?';
      reminder = '先确认现场安全、伤情和紧急救助需求，安排救助或请求支援，再核实经过。';
    }
    if (minor) {
      terms.push('通知监护人');
      if (!hurt) {
        question = '您现在安全吗，需要帮忙联系监护人或翻译吗？';
        en = 'Are you safe now, and would you like help contacting a guardian or an interpreter?';
      }
      reminder = hurt ? reminder + '同时核实年龄、监护人和陪同需求。'
        : '优先确认安全，人工核实年龄、监护人和陪同需求。';
    }
    const all = [...new Set([hurt, minor, ...clues].filter(Boolean))];
    const cues = all.filter(c => !all.some(longer => c !== longer && longer.includes(c)));
    return { topic, question, en, reminder, terms, cues };
  }

  if (physical || argument || denyAction || victim || ongoing || stopped || ongoingRaw) {
    // 否认动作时不能再把「殴打」当当前事实召回；只有仍在发生时才保留动作词。
    const deniedAction = Boolean(denyAction);
    // 整句只有“没打架也没动手”这类纯否认，没有任何可核实的动作、伤情或状态：不给核实卡。
    if (deniedAction && !physical && !argument && !hurt && !victim && !ongoing && !stopped && !corrected && !minor && !denied) return null;
    const clues = [argument, deniedAction || victim ? null : physical, denied, stopped, corrected, victim];
    const terms = deniedAction || (denied && !ongoing) ? ['民间纠纷', '纠纷']
      : physical || ongoing ? ['殴打', '打架斗殴'] : ['民间纠纷', '纠纷'];

    // 正在发生：对外只给一句能当面喊出口的话；警力、处置、救护一律留在内部提示。
    if (ongoing && !hurt) return ask('纠纷', clues, terms,
      '警察！马上停手！',
      'Police! Stop now!',
      '正在发生时不等待模型：先制止伤害、组织救治、请求支援、保护现场；这些是内部动作，不上对方屏幕。');

    // 更正但仍在发生：以现场状态为准，不因为“更正”二字就当成否定。
    if (corrected && !hurt) return ask('纠纷', clues, terms,
      '现在大家都安全吗，能分别说说刚才发生了什么吗？',
      'Is everyone safe now, and could each of you tell me what happened?',
      '对方更正后撤回此前动作与伤情推断；仅说明其本人未动手，不能据此排除他人行为。');

    // 已停手、伤情未知：不追问“是不是停了”，也不默认有人受伤，先问伤情。
    if (stopped && !hurt) return ask('纠纷', clues, terms,
      '有人受伤吗？',
      'Is anyone hurt?',
      '对方称已停手仍要现场确认；先问伤情、再看是否需要救助，分别核实陈述并保护现场与证据。');

    // 否认动作且出现「被打」：对方是被打一方，问安全与伤情，不追问其动手。
    if (deniedAction && victim && !hurt) return ask('纠纷', clues, terms,
      '您现在安全吗？需要医疗帮助吗？',
      'Are you safe now? Do you need medical help?',
      '主客体要分清：此描述里对方是被打一方，不能按实施者询问或定性。');

    // 否认动作或否认伤情：安全确认 + 分别陈述（不预判谁动手、谁受伤）。
    if ((deniedAction || denied) && !hurt) return ask('纠纷', clues, terms,
      '现在大家都安全吗，能分别说说刚才发生了什么吗？',
      'Is everyone safe now, and could each of you tell me what happened?',
      '未见明显伤情仍需确认是否需要帮助，再分别核实各方陈述；否认动作不等于否认伤情。');

    // 只提到打人/动手，没给出现在是否还在发生：先问状态，不推断仍在发生。
    // 只提到打/动手、或原话说“不清楚还在不在打”：先问状态，不推断仍在发生。
    if ((physical || ongoingRaw) && !hurt) return ask('纠纷', clues, terms,
      '现在还有人在动手吗？',
      'Is anyone still being attacked?',
      '「打人了」不能推出此刻仍在发生；先确认是否还在动手、是否有人受伤。');

    return ask('纠纷', clues, terms, '现在大家都安全吗，有人受伤或需要帮助吗？',
      'Is everyone safe now, and is anyone injured or in need of help?',
      '先确认安全和救助需求，再分别核实经过，不预判责任。');
  }

  // 把动作约束在证件附近，避免“手机丢了，带着护照”变成证件遗失。
  const parts = text.split(/[，。；！？,;!?\n]/u);
  const docPart = parts.find(part => document.test(part) && missing.test(part) && !/手机|钱包|行李|钥匙/u.test(part));
  if (docPart && !reportedFound(text) && !/不是丢|没有丢|not (?:lost|missing)/iu.test(text)) {
    return ask('证件', [first(docPart, document), first(docPart, missing)], /护照|passport/iu.test(docPart) ? ['护照', '遗失', '补发'] : ['遗失', '补发'],
      '您最后一次见到这份证件是什么时候、在哪里，需要什么帮助？',
      'When and where did you last see the document, and what help do you need?',
      '先核实证件去向和求助需求，不能据此推断拒绝查验。');
  }
  const period = parts.find(part => stayContext.test(part) && stayTime.test(part));
  const stay = first(period || text, stayContext);
  const time = period && first(period, stayTime);
  const residence = stay?.startsWith('居留');
  const extensionTerms = residence ? ['居留延期', '延长居留期限', '居留期限']
    : stay === '免签' ? ['免签延期', '免签入境', '停留期限']
    : ['停留期限', '延长停留期限', '签证延期'];
  const applied = first(text.replace(/(?:没(?:有)?|未|还没|打算|准备|计划)(?:提交|提出|递交|办理|申请)(?:过)?(?:签证)?(?:延期|续签)/gu, ' '), application);
  if (applied && stay) return ask('停留', [stay, applied], extensionTerms,
    '方便一起核对这次延期申请的受理回执和当前进度吗？',
    'Could we check the receipt and current status of your extension application together?',
    '分别核实申请、受理和审批结果，再核对获准的期限。');

  const job = first(text, work);
  const helping = first(text, /临时帮忙|帮忙(?:干活|搬|端|送|做|收银)|帮(?:朋友|亲戚|家人)(?:搬桌子|看店|端盘子|送餐|干活|收银)/u);
  if (job || helping) {
    const permit = first(text, /(?:没(?:有)?|未取得|无|已有|已经有|持有|有|办了|办好|拿到)(?:外国人)?工作许可(?:证)?/u);
    const clues = [job, helping, permit];
    const terms = ['工作许可', '就业', '工作类居留证件'];
    if (permit && !/^(?:没|未|无)/u.test(permit)) return ask('就业', clues, terms,
      '方便一起核对工作许可的范围和您实际从事的活动吗？',
      'Could we check what your work permit covers and what you do here?',
      '核实许可信息与实际活动，不根据口述判断许可是否适用。');
    if (helping) return ask('就业', clues, terms, '请问是谁安排您来帮忙的，有报酬吗？',
      'Who arranged for you to help here, and will you be paid?',
      '核实活动内容、关系和报酬，临时帮忙本身不足以认定就业。');
    return ask('就业', clues, terms, '能介绍一下您在这里做什么、由谁安排、是否有报酬吗？',
      'What do you do here, who arranged it, and are you paid?',
      '核实实际活动、报酬和工作许可情况，不凭在场或签证类型作判断。');
  }

  if (stay && time && !/(?:已经|早已|已)离境/u.test(text)) {
    if (residence) return ask('停留', [stay, time], ['居留期限', '延长居留期限'],
      '方便核对一下居留证件上的有效期和最新的办理记录吗？',
      'Could we check the dates on your residence permit and the latest application record?',
      '核实证件类型、期限及申请进度，不能仅凭口述判断居留状态。');
    return ask('停留', [stay, time], ['停留期限', '入境日期', stay === '免签' ? '免签入境' : '停留天数'],
    '您最近一次何时入境，记录上允许您停留到哪一天？',
    'When did you last enter the country, and until what date are you allowed to stay?',
    '区分签证有效期、获准停留期限和实际入境日期，核对延期记录，不推算逾期天数。');
  }

  const doc = first(text, document);
  const evidence = first(text, elsewhere) || first(parts.find(part => document.test(part) && absent.test(part)) || '', absent)
    || (doc && first(text, /只有照片|只有复印件|原件没带|原件不在身边/u));
  const verify = first(text, /查验(?:证件|护照)|查证件|核验(?:证件|护照)|交验|拒绝出示|证件查验|随身携带/u);
  if (doc && (evidence || verify || /护照(?:已|快|已经)?(?:过期|到期)/u.test(text))) {
    return ask('证件', [doc, evidence, verify], ['随身携带', '查验'],
      '请问您多大了，现在随身带有哪些身份证件？',
      'How old are you, and what identification do you have with you?',
      '核实年龄、证件种类、原件去向和求助需求，不能把未出示等同于拒绝配合。');
  }

  const home = first(text, lodging) || first(text, englishStay);
  const host = first(text, /房东|留宿人|租客|旅馆|酒店|宾馆|民宿|出租屋|朋友家/u);
  const registration = first(text, /网登|登记|住宿申报|住宿报备/u);
  const completionText = text
    .replace(/(?:登记|申报|网登|办好|办理)(?:了|过|好了)?(?:吗|没有|没|了没)/gu, ' ')
    .replace(/没去(?:过)?(?:派出所|窗口|现场)(?:办理)?登记过?/gu, ' ')
    .replace(/(?:没(?:有)?|未|不曾|还没|并非|不是|准备|打算)(?:已|已经|在网上|网上|在线|帮忙|帮他|帮我|代|代为){0,4}(?:办理|办好|办了|办过|登记|申报|网登|报备|提交|代办)(?:过|了)?/gu, ' ');
  const done = first(completionText, registered);
  if (home || (registration && (host || /朋友.{0,5}(?:网上|代办|帮忙|帮我|帮他)/u.test(text)))) {
    const terms = ['住宿登记', '留宿人'];
    if (/网上|线上|网登|在线/u.test(text)) terms.push('网上住宿登记');
    const place = raw.replace(/(?:不是|没有|未|并非|没)住在?(?:酒店|宾馆|旅馆)|\bnot (?:staying )?(?:in |at )?(?:a |the )?hotel\b/giu, ' ');
    if (hotelStay.test(place)) return ask('住宿', [home, host, registration], ['住宿登记', '旅馆'],
      '可以和酒店前台核对一下这次入住的日期和登记记录吗？',
      'Could we check the dates and registration for this stay with the hotel front desk?',
      '先核对酒店和本次入住日期，再请前台核对登记及报送情况。口述和预订信息都需要核实。');
    const pending = first(raw, /未确认|未收到|没收到|没看到|没查到|没找到|没有回执|没有凭证|尚未核实|提交中|审核中|只(?:是)?填|待审核|待确认|\b(?:pending|no receipt|no confirmation|not confirmed|submitted|applied)\b/iu);
    if (pending) return ask('住宿', [home, host, registration, pending], terms,
      '有这次申请的回执或办理结果吗？方便核对一下地址和日期吗？',
      'Do you have a receipt or an update on your application? Could we check the address and dates?',
      '分清填表、提交与办理结果。请核实本次入住记录，未见回执也不能直接认定未办。');
    if (done || /\b(?:registered|filed) (?:my|our|this|his|her|the) stay\b/iu.test(raw.replace(/\b(?:never|not) registered\b/giu, ' '))) return ask('住宿', [home, host, done, registration], terms,
      '有这次入住的登记记录吗？如有，方便核对地址和日期吗？',
      'Do you have a registration record for this stay? If so, could we check the address and dates?',
      '先核对本次住宿登记记录，包括朋友代办或网上办理的情况，不预设需要补办。');
    return ask('住宿', [home, host, registration, first(text, /没去派出所|没去现场|没去窗口|没登记|未登记|没有登记/u)], terms,
      '您或留宿您的人是否办过这次住宿登记，包括在网上办理？',
      'Have you or your host registered this stay, including online?',
      '核实入住时间、住宿类型及登记记录，未去现场不能说明没有登记。');
  }
  if (hurt) return ask('求助', [hurt], [], '', '', '');
  return null;
}

export function fieldCheck(input) {
  return typeof input === 'string' ? check(activeText(input), input) : null;
}

// 定向检索只看记录自身的法名和条号，不把正文引用的另一条当成条号。
const string = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const lawKey = name => string(name).normalize('NFKC').replace(/\s+|中华人民共和国|\([^()]*\)|修正|修订|年版/gu, '')
  .replace(/出入境管理法/gu, '出境入境管理法').replace(/治安处罚法/gu, '治安管理处罚法');
const recordLaw = row => lawKey(row.law).replace(/[《》]/gu, '');
const recordNum = row => string(row.article) || string(row.num);
const digits = '零一二三四五六七八九';
const scales = { 十: 10, 百: 100, 千: 1000 };

function decimal(text) {
  let sum = 0, n = 0;
  for (const ch of text.replace(/〇/gu, '零')) {
    if (scales[ch]) { sum += (n || 1) * scales[ch]; n = 0; }
    else n = 10 * n + (digits.includes(ch) ? digits.indexOf(ch) : Number(ch));
  }
  return String(sum + n);
}

const articlePattern = /第?([零〇一二三四五六七八九十百千\d]+)条(?:之([零〇一二三四五六七八九十百千\d]+)(?![款项]))?/gu;
function articleRefs(text) {
  const value = text.normalize('NFKC').replace(/\s+/gu, '');
  if (/^第?[\d零〇一二三四五六七八九十百千]+$/u.test(value)) return [{ number: decimal(value.replace('第', '')), index: 0 }];
  return Array.from(value.matchAll(articlePattern), m => ({
    number: decimal(m[1]) + (m[2] ? `之${decimal(m[2])}` : ''), index: m.index,
  }));
}

function targeting(query, rows) {
  const q = lawKey(query);
  const names = new Set(rows.map(recordLaw).filter(name => name.length > 1 && q.includes(name)));
  const titles = Array.from(q.matchAll(/《([^》]+)》/gu), m => ({ name: m[1], index: m.index, end: m.index + m[0].length }));
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    let pos = q.indexOf(name);
    while (pos !== -1) {
      if (!titles.some(t => pos >= t.index && pos < t.end)) titles.push({ name, index: pos, end: pos + name.length });
      pos = q.indexOf(name, pos + name.length);
    }
  }
  titles.sort((a, b) => a.index - b.index);
  // “请给一条问句”里的“条”表示数量。保留明确条号、法名紧邻的简写、独立条号和并列条号。
  const refs = articleRefs(q).filter(ref => {
    const before = q.slice(0, ref.index);
    const item = q.slice(ref.index);
    const after = item.slice(item.indexOf('条') + 1);
    if (titles.some(t => t.end === ref.index) || !item.includes('条')) return true;
    if (/^(?:简短的?|可供|便于当面)?(?:建议|话术|提示|问句|问题|消息|线索|信息|记录|短信|中英|英文|中文|双语|沟通|翻译|方法|路径|路线|鱼|街|路|狗)/u.test(after)) return false;
    if (item.startsWith('第') || !before || /(?:法|条例|办法|公约|法典|规定|细则|条[、及和或,，])$/u.test(before)) return true;
    if (/(?:请给|给我|提供|生成|写|列出|给出|推荐|需要|想要|收到|查看了|有|说)(?:民警|警员|我们|旅客|我)?$/u.test(before)) return false;
    return !after || /^[，,。?？、；;！!：:之款项]/u.test(after) || /(?:查|核对|适用|比对|依据|根据|引用|参照|法条|条文)$/u.test(before) ||
      /^(?:规定|怎么|如何|是|内容|原文|的|是否|说|有|适用|和|及)/u.test(after);
  });
  if (!refs.length && titles.length === 1 && /^第?\d+$/u.test(q.slice(titles[0].end))) {
    refs.push({ ...articleRefs(q.slice(titles[0].end))[0], index: titles[0].end });
  }
  for (const ref of refs) {
    const title = titles.filter(t => t.end <= ref.index).at(-1) || (titles.length === 1 ? titles[0] : undefined);
    // 查不到所指法律时不能降级为跨法同号检索。
    const prefix = q.slice(title?.end ?? 0, ref.index);
    ref.law = /(?:法|条例|办法|公约|法典|规定|细则)$/u.test(prefix) ? null : title?.name;
  }
  return { titles, refs };
}

const stop = new Set(`应当 可以 本法 规定 行为 其他 以及 或者 依照 进行 有关 机关 公安 人民 国家 法律 依法 予以
  外国 国人 外籍 中国 境内 涉外 人员 一个 怎么 如何 什么 现在 今天 这个 处理 是否 没有 已经 需要 可能
  小时 现场 情况 仅有 证件 登记 咨询 旅游 居住 游客 签证 过期`.split(/\s+/u));
const background = /外国人(?:士|员)?|外国(?:游客|友人|旅客|公民)|外籍(?:人士|游客|人员|旅客|公民)?|老外|涉外人员|在中国(?:境内)?|派出所|二十四小时|24小时/gu;
const domain = `违约 合同 侵权 婚姻 继承 物权 犯罪 量刑 故意伤害 诈骗 走私 毒品 非法拘禁 正当防卫 紧急避险 管辖 引渡 外交豁免 领事 条约 难民 酷刑 战争罪 海洋权益`.split(' ');
const aliases = [
  [/砸坏|砸了|打砸|摔坏|弄坏|损坏|砸店/u, '损毁'],
  [/偷了|偷走|被偷|小偷|扒窃|顺走/u, '盗窃'],
  [/车祸|撞车|撞人/u, '交通事故'],
  [/喝醉|喝了酒|醉汉/u, '醉酒'],
  [/签证(?:已|已经|早已)?过期/u, '签证过期'],
  [/居留许可(?:已|已经|早已)?过期/u, '居留许可过期'],
  [/超过(?:了|允许的|获准的)?停留期/u, '超过停留期限'],
  [/没(?:有)?续签|未续签/u, '没续签'],
  [/没(?:有)?带(?:护照|证件)|忘带(?:护照|证件)/u, '未携带'],
];

function keywordsOf(row) {
  const words = Array.isArray(row.keywords) ? row.keywords : string(row.keywords).split(/[\s,，、;；]+/u);
  return [...new Set(words.filter(k => typeof k === 'string').map(k => k.trim()).filter(k => k.length > 1 && !stop.has(k)))];
}

function lexicalQuery(text) {
  const field = check(text);
  const q = text.replace(background, ' ').replace(new RegExp(noInjury, 'gu'), ' ');
  const words = q.match(/[\p{L}\d]{2,}/gu) || [];
  const grams = new Set();
  for (const word of words) {
    for (let i = 1; i < word.length; i++) {
      const pair = word.slice(i - 1, i + 1);
      if (!stop.has(pair)) grams.add(pair);
    }
  }
  const focus = field?.terms || [];
  const related = aliases.filter(([pattern]) => pattern.test(q)).map(([, word]) => word);
  const terms = [...new Set([...focus, ...related, ...domain.filter(k => q.includes(k))])];
  return { q, grams, words, terms, focus };
}

function recordContent(row) {
  return string(row.text) || string(row.content) || string(row.gist) || string(row.summary);
}

function scoreRow(row, search, raw) {
  const { q, grams, words, terms, focus } = search;
  const content = recordContent(row);
  const topic = string(row.topic);
  const body = `${topic} ${content} ${string(row.gist)}`;
  const keywords = keywordsOf(row);
  const direct = keywords.filter(k => (q.includes(k) || (k.startsWith('外国人') && k.length > 4 && q.includes(k.slice(3)))) && raw.includes(k) &&
    (k !== '旅游签证' || focus.includes('就业') || !/就业|工作许可/u.test(topic)) &&
    (!/^(?:网上办理|网上登记|线上登记|房东|旅馆|民宿|未登记|没登记|租房)$/u.test(k) || focus.includes('住宿登记') || raw === k));
  const relevant = terms.filter(t => keywords.includes(t) || body.includes(t));
  const expanded = relevant.filter(t => !raw.includes(t));
  const matched = [...new Set([...direct, ...relevant.filter(t => q.includes(t) && raw.includes(t))])];
  const hit = direct.reduce((n, k) => n + 2 + Math.min(k.length, 8) / 2, 0);
  let shared = 0;
  for (const gram of grams) if (body.includes(gram)) shared++;
  const sim = shared / Math.max(1, grams.size);
  const exact = words.filter(w => !stop.has(w) && body.includes(w) && (w.length > 2 || words.length === 1 && raw === w));
  const similar = shared >= 2 && sim >= 0.16;
  if (!hit && !relevant.length && !similar && !exact.length) return null;
  let score = hit + sim * 4 + Math.min(exact.length, 3) * 2;
  for (const k of direct) if (k.length >= 3 && (k === raw || topic.includes(k))) score += 5;
  for (const t of relevant) {
    score += focus.includes(t) ? 4 : 3;
    if (topic.includes(t)) score += 2;
  }
  // 一般核实优先返回相应事项本身。明确问处罚时保留相应候选的优先级。
  if (focus.length && /处罚|罚则/u.test(topic)) score += /处罚|罚款|怎么罚|责任/u.test(q) ? 6 : -3;
  return { content, matched: matched.slice(0, 4), expanded: expanded.slice(0, 4), score };
}

/** 与 agent.mjs 的 localSearch 返回值一致。只读取调用方传入的资料。 */
export function rankRecords(query, records, limit = 4) {
  const result = { mock: false, local: true, articles: [] };
  const count = Number.isFinite(limit) ? Math.trunc(limit) : 0;
  const raw = string(query).trim();
  if (!raw || !Array.isArray(records) || count < 1) return result;
  const rows = records.filter(r => r && typeof r === 'object' && !Array.isArray(r));
  const { refs, titles } = targeting(raw, rows);
  if (!refs.length && !titles.length) {
    const clue=nextField(raw);
    if (clue && !clue.terms.length && !/处罚|条文|哪条|依据|法律|规定|法规/u.test(raw)) return result;
    if (!clue && /^(?:我|他|她)?(?:于|在)?(?:上个月|本月|这个月|昨天|前天|今天|[一二三四五六七八九十\d]+月)?(?:[一二三四五六七八九十\d]+[日号])?入境[。.]?$/u.test(raw)) return result;
  }
  const search = lexicalQuery(activeText(raw) + (englishStay.test(raw) ? ' 住宿登记' : ''));
  const candidates = [];
  for (const row of rows) {
    const law = recordLaw(row);
    const num = recordNum(row);
    if (!refs.length && titles.length && !titles.some(t => t.name === law)) continue;
    const hit = scoreRow(row, search, raw);
    if (!hit && !refs.length && !titles.length) continue;
    const numbers = articleRefs(num).map(r => r.number);
    const order = refs.findIndex(r => (r.law === undefined || r.law === law) && numbers.includes(r.number));
    if (refs.length && order < 0) continue;
    const source = string(row.source);
    const article = {
      id: string(row.id), law: string(row.law), num, origin: 'local',
      source: /^https?:\/\/[^\s/]+/i.test(source) ? source : '',
      matched: hit?.matched || [], expanded: hit?.expanded || [],
      content: (hit?.content ?? recordContent(row)).slice(0, 800),
      status: string(row.status), level: string(row.level),
    };
    const key = law && num ? `${law}|${numbers.join(',') || num}` : article.id || row;
    candidates.push({ article, key, score: refs.length ? -order : hit?.score || 0 });
  }
  const seen = new Set();
  for (const { article, key } of candidates.sort((a, b) => b.score - a.score)) {
    if (seen.has(key)) continue;
    seen.add(key);
    result.articles.push(article);
    if (result.articles.length >= count) break;
  }
  return result;
}

// 在核实规则之上处理缺信息和改口。澄清类问句不附带推测的条号。
const foundCue = /(?:已经|刚刚?|又|后来|终于|现已)?(?:找回了|已找到|找到了|找回护照|找到护照)(?!手机|钥匙|钱包|行李|他人)|\b(?:i|we|they|he|she)(?:['’]ve|['’]s| have| has)? (?:just |already )?found (?:it(?! difficult| hard)|(?:my |the |our |his |her )?(?:passport|document))\b|\b(?:passport|document) (?:is no longer missing|has been found)\b/iu;
export function reportedFound(text) {
  return foundCue.test(text.replace(/(?:没(?:有)?|还没|未|并未|没有能|未能|尚未)(?:找回|找到)(?:了)?/gu,' '));
}
const correctionCue = /更正|改口|说错|刚才有误|搞错|并不是|其实是|重新核实|不是.+而是|不是.+，是|\b(?:correction|i was wrong|let me correct)\b/iu;
export function corrected(text) {return correctionCue.test(text)||reportedFound(text)}
export function revisedText(text) {
  const revised=text.replace(/^.*(?:更正(?:为)?|改口(?:说)?|说错了?|刚才有误|搞错了?|其实是|重新核实(?:后)?|而是|\bcorrection\b|\bi was wrong\b)[，,：:。\s]*/iu,'').trim();
  return revised.length>=2?revised:text;
}
const translatorWanted = /(?:需要|希望|想|请|帮忙)(?:找|要|请|联系|安排|提供|帮忙|一名|一个|位|名|口译|英文|英语){0,4}翻译|\b(?:need|want|request) (?:an? )?interpreter\b/iu;
const ambiguousDoc = /(?:证件的事|哪种证件|什么证件|证件问题|证件怎么办|证件怎么处理)/u;
const ambiguousReg = /(?:没登记|没有登记|未登记|登记的事|登记怎么办|登记怎么处理)/u;
function prompt(topic,question,en,reminder){return {topic,question,en,reminder,cues:[],terms:[]}}
export function nextField(context, latest=context) {
  const combined=fieldCheck(context);
  const recent=latest===context?combined:fieldCheck(latest);
  const priority=c=>c?.terms.includes('急救') || c?.terms.includes('通知监护人');
  if(priority(recent))return recent;
  if(priority(combined))return combined;
  if (/(?:又|再次|还是)(?:遗失|丢|不见|找不到)|lost (?:it )?again/iu.test(latest) && document.test(context))return prompt('证件',
    '您现在能找到这份证件吗？需要什么帮助？','Can you find this document now? What help do you need?',
    '先核实目前的情况，避免沿用之前找回或遗失的状态。');
  if(reportedFound(latest))return prompt('物品找回',
    '您找回的是刚才提到的那件物品吗？还需要帮助吗？',
    'Is this the item you mentioned earlier? Do you still need help?',
    '请确认找回的物品和当前需求。未经核实，不把之前的遗失状态延续到本轮。');
  if(translatorWanted.test(latest.replace(/(?:不|没|无需)(?:再)?(?:需要|想|要|希望|请)|(?:don.t|do not|no longer) (?:want|need)/giu,' ')))return prompt('沟通需求',
    '您希望使用哪种语言？需要我们帮忙联系口译员吗？',
    'Which language would you prefer? Would you like us to contact an interpreter?',
    '先确认现场安全和语言需求，重要信息请由合适的翻译人员协助核实。');
  const base=recent||combined;
  if(base?.topic==='住宿' && /(?:上次|上一次|以前|此前|之前)(?:的)?(?:入住|住宿|登记|记录)|不是这次(?:入住|住宿|登记)/u.test(latest))return prompt('住宿',
    '这次入住后，您或留宿您的人另外办过登记吗？','Have you or your host registered this stay separately?',
    '把之前的记录和本次入住分开核对，不能据此推断本次是否已办。');
  if (base?.topic === '住宿' && !recent && /这次没办|未办理|没有办理|并未登记|并未代办|没有代办|没有提交|尚未提交|还没办|not registered|did not register/iu.test(latest)) return fieldCheck('住宿登记还没办');
  if(base?.topic==='就业' && /(?:未|没(?:有)?|不)(?:收[到取]?|拿到?|领取|获得|支付)(?:过|了)?(?:任何)?(?:报酬|工资|钱)|无偿/u.test(latest))return prompt('就业',
    '请问是谁安排的？您具体帮了什么忙？','Who arranged this, and what exactly did you help with?',
    '对方提到未收报酬。继续核实实际安排和活动内容，不仅凭在场或报酬作出判断。');
  if(base)return base;
  if(ambiguousDoc.test(latest))return prompt('证件类型待确认',
    '您指的是哪一种证件？需要什么帮助？','Which document do you mean? What help do you need?',
    '证件类型与需求尚不明确，先询问，不猜测。');
  if(ambiguousReg.test(latest) && !/婚姻|结婚|企业|工商|车辆|户口|房产|户籍|不动产/u.test(latest))return prompt('登记类型待确认',
    '请问您指的是哪一种登记？','What kind of registration do you mean?',
    '先确认登记事项，暂不套用住宿登记规则。');
  return null;
}
export function clarify(original, latest, replace=false) {
  const updated=replace||corrected(latest);
  const raw=updated?revisedText(latest):latest;
  const focus=updated?raw:[original,raw].join('。');
  const field=nextField(focus,raw);
  return {field,focus,updated};
}
