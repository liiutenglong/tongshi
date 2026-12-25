/** 本地核实问题。选项记录的是对方陈述，不代替人工确认。 */
export interface Check {
  label: string;
  zh: string;
  en: string;
  note: string;
  /** 对方可能怎么答：只作辨认提示，不自动记为对方陈述 */
  answers?: { zh: string; en: string }[];
}
export const checks: Record<string, Check[]> = {
  'c-reg': [
    {label:'尚不清楚',zh:'您或留宿您的朋友办过这次住宿登记吗？',en:'Have you or your host registered your stay at this address?',note:'未去现场不代表未登记。先确认是否网上办理或由留宿人代办。'},
    {label:'朋友已办',zh:'能确认一下登记的是这个地址、这次入住吗？',en:'Could you confirm that the registration is for this address and this stay?',note:'对方称朋友已办。先核对地址和入住时间，暂不提示补办。'},
    {label:'本人已办',zh:'这次登记是什么时候办理的？',en:'When did you register this stay?',note:'对方称本人已办。核对登记时间及对应地址。'},
    {label:'表示未办',zh:'您是什么时候开始住在这个地址的？',en:'When did you start staying at this address?',note:'对方表示未办。核实入住时间、住宿类型和登记信息后再判断。'},
  ],
  'c-id': [
    // 开场不问年龄：先表明身份与事由、请其出示证件。十六周岁与十八周岁分开判断，不在开场问句里问。
    {label:'依法查验待确认',zh:'您好，我们是警察，需要核实您的身份。请出示您的护照、其他国际旅行证件或停留居留证件。',en:'Hello, we are police officers. We need to verify your identity. Could you show us your passport, another international travel document, or your stay or residence permit?',note:'先确认是否属于依法查验；对求助类到场不要默认查验。年龄按十六周岁、十八周岁分别判断，需要时单独核实，不放在问句里。对方未回答前不预设“没带”。',
      answers:[{zh:'好的，这是我的护照。',en:'Okay, here is my passport.'},{zh:'我没带在身上。',en:"I don't have it with me."}]},
    {label:'证件在别处',zh:'您的证件放在哪里？能联系代管的人帮您确认一下吗？',en:'Where is your document? Could you contact whoever is keeping it to confirm?',note:'确认证件现在在谁手里、能否取回或请人送来；核实清楚前记为未确认，不先按遗失或拒绝配合处理。',
      answers:[{zh:'我放在酒店了。',en:'I left it at the hotel.'},{zh:'在我朋友那里。',en:'My friend has it.'}]},
    {label:'可能遗失',zh:'您最后一次看到这份证件是在什么地方？',en:'Where did you last see this document?',note:'按可能遗失了解经过：最后见到的时间、地点、是否已挂失或报案，先看求助需要；在核实前不按拒绝查验处理。',
      answers:[{zh:'我找不到这份证件了。',en:"I can't find this document."},{zh:'可能被偷了。',en:'It may have been stolen.'}]},
    {label:'需要帮助',zh:'您需要我们帮您联系翻译，或者联系监护人吗？',en:'Would you like us to contact an interpreter, or to reach your guardian?',note:'听不懂不等于不配合。涉及未成年人时核实年龄并联系监护人或翻译；翻译功能不代替法定翻译程序。',
      answers:[{zh:'我需要翻译。',en:'I need an interpreter.'},{zh:'我还不满十八岁。',en:'I am under 18.'}]},
  ],
  'c-overstay': [
    {label:'待核对',zh:'您最近一次入境是哪一天？',en:'When did you last enter the country?',note:'区分签证有效期、允许停留期限和实际入境日期。'},
    {label:'已申请延期',zh:'您能提供这次延期申请的受理信息吗？',en:'Do you have a receipt for your extension application?',note:'申请状态与审批结果需要分别核实。'},
    {label:'日期不清',zh:'您能提供入境记录供核对吗？',en:'Could you show us your entry record so we can check the date?',note:'待核实原始记录，暂不计算逾期天数。'},
  ],
  'c-work': [
    {label:'待核对',zh:'请介绍一下您今天在这里做什么。',en:'Could you tell us what you are doing here today?',note:'先核实活动性质，不凭在场或签证名称认定就业情况。'},
    {label:'临时帮忙',zh:'是谁安排的？您是否会获得报酬？',en:'Who arranged this, and will you be paid?',note:'核对实际安排、关系和报酬情况。'},
    {label:'有工作许可',zh:'方便一起核对您的工作许可信息吗？',en:'Could we check your work permit details together?',note:'核对证件和实际活动，不能根据描述直接作结论。'},
  ],
  'c-dispute': [
    // “打人了”不能推断此刻仍在发生，也不用通用纠纷句替代。
    {label:'情况未明',zh:'现在还有人在动手吗？',en:'Is anyone still being attacked?',note:'不能从“打人了”推出此刻仍在发生。先看现场危险和伤情；国籍、身份不能代替行为事实。正在发生时不等待模型或低头操作手机。'},
    {label:'已停止',zh:'有人受伤吗？',en:'Is anyone hurt?',note:'已停止时先看伤情与救治需要（不默认有人受伤），分别核实当事人和目击者陈述，保护现场与证据；没有证据前不写罪名、罚则，也不默认调解。'},
    {label:'更正为否定',zh:'请您说一下刚才发生了什么。',en:'Could you tell me what happened just now?',note:'对方改称没有动手时，撤回动作与伤情的旧推断；仍有明确受伤描述则保留，不据此排除他人行为。'},
  ],
};
