/** 送审样例数据：只用于老师审阅，未接入现场问答流程，也不替代法制/外语/民警签核。
 *  文案按《outputs/通事-场景与依据复核.md》整理；未确认一律保留「未确认」，不写结论。 */

export interface ReviewBranch {
  /** 证件类按「依法查验待确认 / 证件在别处 / 可能遗失 / 需要语言协助」分；
   *  冲突类按「未明 / 正在发生 / 已停止 / 更正为否定」分（更正为否定是民警改判，不是对方陈述）。 */
  state: '未明' | '正在发生' | '已停止' | '更正为否定' | '依法查验待确认' | '证件在别处' | '可能遗失' | '需要语言协助';
  /** 给对方辨认的双语示例（民警选定后才当作回答，不自动记录为对方陈述） */
  answer?: { zh: string; en: string };
  /** 民警提示：内部用，不上对方屏幕 */
  officer: string;
  /** 对外单句：只这一句能上对方屏幕 */
  phrase?: { zh: string; en: string };
  /** 待核事项 */
  pending?: string;
}

export interface ReviewCase {
  id: string;
  title: string;
  /** 送审状态：未签核 */
  status: '未签核';
  /** 这一例要守住的三条边界 */
  guards: string[];
  branches: ReviewBranch[];
  /** 依据定位与待核 */
  references: { label: string; note: string }[];
}

export const ID_CASE: ReviewCase = {
  id: 'review-id',
  title: '证件核验与遗失求助',
  status: '未签核',
  guards: [
    '开场只表明身份与事由、请其出示证件，不问年龄；年龄门槛放民警提示里，事实不明且影响适用时单独确认。',
    '未满 18 岁与未满 16 岁不合并判断，核实前不写「未成年」。',
    '未出示不等于拒绝配合；翻译功能不代替法定翻译程序。',
  ],
  branches: [
    {
      state: '依法查验待确认',
      officer: '对方还没回答时先不替其预设「没带」或「遗失」；同时看现场是否需要语言协助。',
      phrase: {
        zh: '您好，我们是警察，需要核实您的身份。请出示您的护照、其他国际旅行证件或停留居留证件。',
        en: 'Hello, we are police officers. We need to verify your identity. Could you show us your passport, another international travel document, or your stay or residence permit?',
      },
      pending: '可接受的证件范围以条文与实务复核为准，英语表达不得扩大范围。',
    },
    {
      state: '证件在别处',
      answer: { zh: '我放在酒店了。', en: 'I left it at the hotel.' },
      officer: '记为「证件不在身边」，不要记成遗失；核对是否可联系酒店确认。',
      phrase: { zh: '您能联系酒店，确认证件还在那里吗？', en: 'Could you contact the hotel to check if your document is still there?' },
    },
    {
      state: '可能遗失',
      answer: { zh: '我找不到护照了。', en: "I can't find my passport." },
      officer: '记为「可能遗失」，先了解最后见到的时间地点和求助需要，不按拒绝查验处理。',
      phrase: { zh: '您最后一次看到护照是在什么地方？', en: 'Where did you last see your passport?' },
    },
    {
      state: '需要语言协助',
      answer: { zh: '我听不懂。', en: "I don't understand." },
      officer: '转语言协助分支；不要因为听不懂就推断不配合。',
      phrase: { zh: '您希望用哪种语言沟通？', en: 'Which language would you prefer to use?' },
      pending: '法定翻译程序另按规范办理。',
    },
  ],
  references: [
    { label: '出境入境管理法第三十八条第一款（crj-38）', note: '年满十六周岁、境内停留居留、法定证件类别；核实阶段不等同拒绝。' },
    { label: '人民警察法第九条第一款（jc-9）', note: '当场盘问检查的嫌疑条件与出示证件要求，与一般求助分开。' },
  ],
};

export const CONFLICT_CASE: ReviewCase = {
  id: 'review-conflict',
  title: '冲突求助与伤情核实',
  status: '未签核',
  guards: [
    '「打人了」不能推出此刻还在发生；不以国籍或身份作定性依据。',
    '先看现场危险与伤情；正在发生时不等模型、不低头操作手机。',
    '没有伤情与行为证据前，不写罪名、不写罚则、不默认调解。',
  ],
  branches: [
    {
      state: '未明',
      officer: '当前状态未明。先确认是否还有人动手、是否有人受伤，再选下面三项之一。',
      phrase: { zh: '现在还有人在动手吗？', en: 'Is anyone still being attacked?' },
      pending: '仅有报警描述，不定性、不定责。',
    },
    {
      state: '正在发生',
      officer: '优先制止伤害、组织救治，核实人员情况，保护现场并固定证据；按岗位规范处置。',
      phrase: { zh: '警察！马上停手！', en: 'Police! Stop now!' },
      pending: '处置措施须按现场规范与授权，界面不代替指挥。',
    },
    {
      state: '已停止',
      officer: '查看伤情与救治需要，分别核实当事人和目击者陈述，保护现场与证据。',
      phrase: { zh: '您哪里受伤了？', en: 'Where are you hurt?' },
      pending: '伤情鉴定与案件定性由有权人员依程序办理。',
    },
    {
      state: '更正为否定',
      answer: { zh: '他没打人，只是争吵。', en: "He didn't hit anyone. It was just an argument." },
      officer: '撤回动作、伤情与相关引文的旧推断；这句只说明「他没动手」，不能据此排除其他人动手，也不自动推导「没有受伤」。',
      phrase: { zh: '请您说一下刚才发生了什么。', en: 'Could you tell me what happened just now?' },
    },
  ],
  references: [
    { label: '公安机关办理伤害案件规定第十一、十二条', note: '区分正在发生与已经发生；该文件未在本地 158 条内，效力与衔接待法制老师核。' },
    { label: '人民警察法第二十一条', note: '涉及救助与及时查处；不能据此直接定责。' },
    { label: '治安管理处罚法第五十一条、刑法第二百三十四条', note: '先核行为与证据，不能仅凭「打人」输出罚则或罪名。' },
  ],
};

export const REVIEW_CASES = [ID_CASE, CONFLICT_CASE];
