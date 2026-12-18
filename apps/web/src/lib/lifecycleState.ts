/** Reviewed lifecycle terms keep machine status codes out of model translation. */
export const lifecycleState=(value:string)=>({
 pending:'待校验',ready:'可用',invalid:'校验异常',archived:'已归档',deleted:'回收站',
 pending_queue:'待排队',queued:'等待执行',running:'正在执行',paused:'已暂停',canceled:'已取消',failed:'执行失败',succeeded:'训练完成',
 pending_evaluation:'待独立评估',evaluating:'评估中',evaluated:'评估完成',evaluation_failed:'评估执行失败',
 completed:'评估完成',passed:'评估完成',rejected:'评估完成',pending_review:'待发布审核',approved:'已审核',
 listed:'已上架',published:'已发布',rolled_back:'已回滚',deployed:'已部署'
} as Record<string,string>)[value]||value

