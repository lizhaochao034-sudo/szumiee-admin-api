-- 在使用专用开户角色的部署中执行，训练营列表与座位管理共用。
GRANT SELECT (camp_periods), INSERT (camp_periods) ON zg.account TO member_account_import_writer;
