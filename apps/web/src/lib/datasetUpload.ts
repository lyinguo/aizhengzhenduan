import { api, ApiError, apiUrl, tokenStore } from './api'
import { datasetValidationMessage } from './datasetInput'

export function importDatasetFiles(files: File[], target: {dataset_id:string} | {draft:object}, update:(n:number)=>void) {
  const body=new FormData()
  if ('draft' in target) body.append('draft',JSON.stringify(target.draft))
  else body.append('dataset_id',target.dataset_id)
  for(const file of files) {
    if(file.webkitRelativePath) body.append('files',file,file.webkitRelativePath)
    else body.append('file',file)
  }
  return uploadDataset('/lifecycle/dataset-packages',body,update)
}

export function issueText(error: any) {
  const file = [error.sample_id, error.filename].filter(Boolean).join(' · ')
  const fix = error.reason || datasetValidationMessage(error.code)
  return [file, fix, error.other_file && ('重复来源 ' + error.other_file)].filter(Boolean).join(' — ')
}

export function uploadDataset(path: string, form: FormData, update: (value: number) => void) {
  return new Promise<any>((resolve, reject) => {
    const request = new XMLHttpRequest()
    const token = tokenStore.get()
    request.open('POST', apiUrl(path))
    if (token) request.setRequestHeader('Authorization', 'Bearer ' + token)
    request.responseType = 'json'
    request.upload.onprogress = event => {
      if (event.lengthComputable && event.total) update(Math.min(99, Math.floor(event.loaded * 100 / event.total)))
    }
    request.upload.onload = () => update(100)
    request.onerror = () => reject(new Error('上传连接中断，请刷新核对已保存的样本后重试。'))
    request.onabort = () => reject(new Error('已中止上传'))
    request.onload = () => {
      if (request.status === 401 && tokenStore.get() === token) tokenStore.clear()
      if (request.status >= 200 && request.status < 300 && request.response?.created) {
        api?.invalidateTraining()
        resolve(request.response)
        return
      }
      const data = request.response?.error
      const message = data?.message || (request.status === 413 ? '上传过大，请分批上传。' : '上传失败，请核对文件和网络。')
      const issues = data?.details?.issues || []
      reject(new ApiError(request.status, { ...data, message: [message, ...issues.slice(0, 30).map(issueText),
        issues.length > 30 ? '共 ' + issues.length + ' 项错误，先显示前 30 项。' : ''].filter(Boolean).join('\n') }))
    }
    update(0)
    request.send(form)
  })
}

export function packageTemplate(dataset: any) {
  const classes: string[] = dataset.label_schema.map((v: any) => String(v?.key ?? v))
  const samples: Record<string, string>[] = []
  const task = dataset.task_type
  const info = dataset.source_info
  for (const split of ['train', 'val', 'test']) {
    for (const label of task === 'classification' && classes.length ? classes : ['']) {
      const id = 'sample-' + String(samples.length + 1).padStart(3, '0')
      const sample: Record<string, string> = {id, group_id: 'group-' + id, split, image: 'images/' + id + (dataset.data_type === 'wsi' ? '.svs' : '.png')}
      if (task === 'classification') sample.label = label
      if (task === 'instance') sample.annotation = 'annotations/' + id + '.json'
      if (task === 'paired_image') sample.paired_image = 'targets/' + id + '.png'
      if (task === 'segmentation') sample.mask = 'masks/' + id + '.png'
      samples.push(sample)
    }
  }
  return {schema_version: 2, kind: dataset.kind, data_type: dataset.data_type, version: info.draft_version || 'v1',
    classes, provenance: {source: info.source, license: info.license}, samples}
}
