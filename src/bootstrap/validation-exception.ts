import { BadRequestException } from '@nestjs/common';
import type { ValidationError } from 'class-validator';

// 不回显提交的内容、额外字段名、正则表达式或可选值代码。
const labels = new Map(
  Object.entries({
    username: '用户名',
    password: '密码',
    oldPassword: '原密码',
    newPassword: '新密码',
    passwordHash: '密码记录',
    role: '角色',
    status: '状态',
    statusCode: '状态',
    deletedAt: '删除时间',
    id: '所选记录',
    memberId: '队员',
    userId: '账号',
    roleId: '角色',
    appAccessReason: '登录限制原因',
    organizationId: '所属组织',
    memberNo: '队员编号',
    name: '姓名',
    realName: '姓名',
    nickname: '昵称',
    title: '标题',
    content: '内容',
    reason: '原因',
    remark: '备注',
    description: '说明',
    email: '邮箱',
    phone: '手机号',
    mobile: '手机号',
    phonePrimary: '联系电话',
    phoneBackup: '备用电话',
    address: '地址',
    genderCode: '性别',
    birthday: '出生日期',
    birthDate: '出生日期',
    landline: '座机',
    writeMode: '档案补录方式',
    documentTypeCode: '证件类型',
    documentNumber: '证件号码',
    privacyConsentSigned: '隐私授权',
    privacyConsentSignedAt: '授权日期',
    volunteerNo: '义工号',
    smsCode: '短信验证码',
    page: '页码',
    pageSize: '每页条数',
    limit: '查询条数',
    expand: '附加信息',
    asOf: '统计时间',
    activityId: '活动',
    activityIds: '活动列表',
    sessionId: '场次',
    positionId: '岗位',
    startAt: '开始时间',
    endAt: '结束时间',
    startDate: '开始日期',
    endDate: '结束日期',
    from: '开始日期',
    to: '结束日期',
    issuedAt: '发证日期',
    expiredAt: '到期日期',
    templateVersionId: '模板版本',
    policyId: '规则',
    versionId: '规则版本',
    resultValues: '成果数据',
    metricSelection: '成果统计设置',
    metricRequirementCode: '成果填报要求',
    metricSetPointer: '成果统计项目',
    confirmation: '确认选项',
    operationKey: '本次操作',
    items: '所选项目',
  }),
);

function issue(error: ValidationError, parent: string): string {
  const { property, constraints = {} } = error;
  const label = labels.get(property) ?? parent;
  if ('whitelistValidation' in constraints) {
    return labels.has(property)
      ? '此处不允许提交' + label
      : '提交的内容中有多余信息，请刷新页面后重试';
  }
  if (property === 'operationKey') return '本次操作信息有误，请刷新页面后重试';
  if (
    (error.value == null && 'isString' in constraints) ||
    'isDefined' in constraints ||
    'isNotEmpty' in constraints ||
    'arrayNotEmpty' in constraints
  ) {
    return label + '不能为空';
  }
  if ('matches' in constraints) {
    if (property === 'username') return '用户名只能包含字母、数字、下划线和短横线';
    if (property === 'password' || property === 'newPassword')
      return label + '至少需要 8 位，且要同时包含字母和数字';
    if (constraints.matches.includes('6 位数字')) return '请输入六位数字验证码';
    if (constraints.matches.includes('大陆 11 位手机号')) return '请输入正确的十一位手机号码';
  }
  if ('isEnum' in constraints || 'isIn' in constraints) return label + '选项无效，请重新选择';
  if ('arrayUnique' in constraints) return label + '有重复，请重新选择';
  if ('isEmail' in constraints) return '请输入正确的邮箱地址';
  if ('isDateString' in constraints || 'isIso8601' in constraints)
    return label + '格式有误，请重新选择日期或时间';
  // 仅从校验器自带的长度、数量限制中提取数值。
  for (const [rule, prefix, unit] of [
    ['minLength', '至少需要', '个字符'],
    ['maxLength', '最多可填', '个字符'],
    ['arrayMinSize', '至少要选', '项'],
    ['arrayMaxSize', '最多可选', '项'],
    ['min', '不能小于', ''],
    ['max', '不能大于', ''],
  ] as const) {
    const bound = constraints[rule]?.match(
      /(?:than(?: or equal to)?|contain(?: no more than| at least)?) (-?\d+(?:\.\d+)?)(?: |$)/u,
    )?.[1];
    if (bound) return label + prefix + ' ' + bound + (unit ? ' ' + unit : '');
  }
  if ('isInt' in constraints) return label + '请填写整数';
  if ('isNumber' in constraints) return label + '请填写数字';
  if ('isArray' in constraints) return label + '有误，请重新选择';
  // 保留原本已针对业务编写的中文提示，不拼接校验器的字段路径。
  const custom = Object.values(constraints).find((text) =>
    /^[\p{Script=Han}，。、！：\d ]+$/u.test(text),
  );
  return custom ?? label + '格式有误，请检查后重试';
}

export function validationException(errors: ValidationError[]): BadRequestException {
  const messages = new Set<string>();
  function collect(error: ValidationError, parent: string): void {
    if (error.constraints && Object.keys(error.constraints).length)
      messages.add(issue(error, parent));
    for (const child of error.children ?? []) collect(child, labels.get(error.property) ?? parent);
  }
  for (const error of errors) collect(error, '填写的内容');
  // 保留 Nest 的 400 消息数组，由现有全局过滤器合并到原响应信封。
  return new BadRequestException(messages.size ? [...messages] : ['请检查填写的内容后重试']);
}
