# 工作台服务

`server.ts` 提供静态资源和结果文件。默认监听本机。`api.ts` 负责用例目录、需求清单、定时全库指标、业务图、批次明细与共享队列。`replay.ts` 管理本地队列。

- GET /api/cases、/api/overview、/api/graph、/api/runs、/api/runs/:id
- POST /api/rerun 接收 JSON，必填 project 和 case_ids（数组或 all），可选 workers 为 1 至 64。返回 202 表示受理，实际结果以报告为准。
- GET 和 POST /api/settings 只允许本机访问。请求和响应只需要 headless 布尔值，默认 false。保存时保留配置中的其他字段和注释。
- GET /api/jobs 返回本机最近任务。POST /api/jobs/:id/pause、resume、stop 仅控制本地任务，批次边界生效。

通过 pnpm run test:workbench 验证端到端流程。
