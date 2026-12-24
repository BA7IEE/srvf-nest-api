# attendances — 场次考勤与现场事实

现行入口见[场次考勤与授权](../../../docs/reference/attendance-authz-wecom.md)。旧 Sheet 状态机、双审与旧 GPS 写链属于退役前版本，维护当前代码请从本模块注册的控制器开始。

## QR、代签与离线

- 签到、签退均按本场次起止时间（含两端）判断，活动边界和中止签退截止只能缩短打卡窗口。
  本场签退截止后可按权限补签退，默认取本场截止时间。离线补传期限与允许打卡的时间分开判断。
- AttendancePunchCommandService唯一PunchEvent writer/Activity根事务，
  access层仅消费调用方tx；锁序Activity→Session→Identity→QR/Event。
  QR服务只签发/作废/受保护render并同锁复核职责。
  PunchEvent只追加，void/replace用新事实令旧事实失效，segment只由projector投影；
  整单取消按effective facts拒仍有效PunchEvent。
  明文QR token只在受保护SVG进程内，不入JSON/DB/audit/日志，digest/hash也不出App读面。
- staff/proxy/bulk/CSV全部复用同一写核，LoginScoped声明不代替锁后canManageAttendance复核。
  每item重验lease/fence、责任、identity、窗口、segment、seal；
  execute重新验证file digest/parserVersion/rowHash/previewHash，不把preview当授权。
- OfflinePackageService持Activity→OfflinePackage根事务，access层不自开事务，
  review读/approve/reject由独立review service消费同准入。
  正式offline事件只调offlinePunchWithinTransaction；22097零写，
  22098/22099只staging、零PunchEvent，approve才同事务正式化。
  package token/成员凭证/签名仅请求验证边界，不入DB/audit/错误/安全读面。

E3-2 D3 System复核GET需显式GLOBAL Human权限、锁后复核与同事务最小读审计；
窗口/签字仍CLI、各自独立权限，无写HTTP；未启shadow/Gate。
批准只追加、不删除资产，confirmed_gap不清零，unsigned旧证据不升级。
按改动验证状态/audit、cancelled增量闸、锁后报名复核、规模隔离、GPS与QR/offline用例；
App本人读where始终currentUser.memberId，改接口再跑contract。
