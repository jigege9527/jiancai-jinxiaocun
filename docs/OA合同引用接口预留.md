# OA 合同引用

采购、销售等新单录入页可选填合同编号、合同名称、OA 合同 ID、OA 合同网页地址。已有单据可补录。空白不影响原有业务。

统一存储 `contract_ref`：`{version:1, source:"manual"|"oa", external_id, number, title, url}`。有 OA ID 时标记为 OA 来源。合同信息是业务单据的引用快照，修改引用不触发库存或金额变更。

普通单据、独立财务单据及机械记录保存接口接受该对象；也接受 `contract_number`、`contract_title`、`oa_contract_id`、`oa_contract_url` 平铺字段。未提供引用时保留原值，明确传 `contract_ref:null` 清除。地址只接受无账号密码的 HTTP/HTTPS 网页链接，不会自动访问该地址。

查询：`GET /api/v1/contract-links?external_id=OA-ID`，也可用 `number=合同编号`。返回当前账套和登录者授权范围内带合同引用的业务来源，字段含 `row` 和 `domain`。请求沿用当前系统登录状态和 `X-JXC-Account` 公司头；财务及机械来源继续受对应权限限制。

本批只预留引用和查询，不连接外部 OA，不下载附件，也不将填写地址当成完成对接。正式对接需 OA 接口地址、认证方式、合同字段及授权规则。
