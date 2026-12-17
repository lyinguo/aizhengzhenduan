"""CPU engineering tests. Optional integration runs against read-only installed packages."""
import os
from pathlib import Path
import pytest
import torch
from sqlalchemy.orm import sessionmaker
from app.models.entities import MLModel, ModelVersion, Deployment
from app.models.lifecycle import LocalPreset
from app.routers import lifecycle_training as training, lifecycle_evaluation as evaluation
from app.services import lifecycle_training, lifecycle_evaluation, local_presets
from app.services import preset_tuning as tuning
from app.services.dataset_versions import sha
from app.services.model_catalog import sync_catalog, check_version
from test_dataset_lifecycle import lifecycle_app
from test_dataset_packages import create, package


def test_head_remap():
    model=torch.nn.Module()
    model.fc=torch.nn.Linear(2,2)
    state={"fc.weight":torch.eye(2),"fc.bias":torch.tensor([4.,8.])}
    assert not tuning.align_classes(state,model,["tumor","normal"],["normal","tumor"])
    assert state["fc.bias"].tolist()==[8.,4.]
    assert state["fc.weight"].tolist()==[[0.,1.],[1.,0.]]


def test_aligned_pair_and_cell_losses():
    pred=torch.ones((1,1,4,4),requires_grad=True)
    assert tuning.objective("shg_generator",pred,pred*.5).item()==.5
    cells=torch.zeros((1,13,4,4),requires_grad=True)
    tuning.objective("hovernext",cells,torch.zeros((1,2,4,4),dtype=torch.long)).backward()
    assert cells.grad[:,:2].abs().sum()==0
    assert cells.grad[:,2:5].abs().sum()>0 and cells.grad[:,5:].abs().sum()>0


def register_installed(db, kinds):
    # Only use real files on a separate, explicitly enabled SQLite test installation.
    assert db.get_bind().dialect.name=="sqlite"
    root=local_presets.root()
    if set(kinds)&local_presets.CLASSIFICATION:
        path=root/"tissue_semantic"/local_presets.WEIGHT
        data=torch.load(path,map_location="meta",weights_only=True)
        m=MLModel(key="tissue-classifier",license="BSD-3-Clause",name="ResNet18",task="classification")
        db.add(m)
        db.flush()
        v=ModelVersion(model_id=m.id,version="seed-1.0",source="trained",weights_path=str(path),
            params_json={"labels":data["labels"],"arch":data["arch"],"input_size":224})
        db.add(v)
        db.flush()
        db.add(Deployment(model_version_id=v.id,name="test",endpoint="cpu",state="healthy"))
        db.flush()
    sync_catalog(db)
    for kind in kinds:
        version,spec=local_presets.target(db,kind)
        folder, _=local_presets.inspect_package(str(root/kind),spec)
        db.add(LocalPreset(kind=kind,version_id=version.id,directory=str(folder),
                           evidence={"weights_sha256":spec["sha256"]}))
    db.commit()


@pytest.mark.skipif(not os.getenv("TEST_PRESET_DIR"),reason="requires five offline packages")
@pytest.mark.parametrize("kind,mode",
    [(k,"head") for k in tuning.NAMES] +
    [(k,"full") for k in ("tissue_semantic","virtual_shg","virtual_her2")])
def test_local_package_gradient_and_test_split(lifecycle_app,monkeypatch,kind,mode,tmp_path):
    client,db,user=lifecycle_app
    monkeypatch.setattr(local_presets,"root",lambda:Path(os.environ["TEST_PRESET_DIR"]))
    sessions=sessionmaker(bind=db.get_bind(),expire_on_commit=False)
    for module in (lifecycle_training,lifecycle_evaluation):
        monkeypatch.setattr(module,"SessionLocal",sessions)
    # Claim work locally without touching the host queue. Explicit GPU runs must not fall back.
    device = os.getenv("TEST_PRESET_DEVICE", "cpu")
    assert device in ("cpu", "cuda")
    monkeypatch.delenv("TRAINING_REDIS_URL", raising=False)
    from app.models.entities import Worker
    from app.worker import WorkerLoop
    loop = WorkerLoop("test", device)
    loop.register(db)
    worker = db.query(Worker).filter_by(name=loop.name).one()
    worker.kind = "training"
    worker.capabilities_json = {**worker.capabilities_json, "kinds": [], "training": True, "evaluation": True}
    db.commit()
    register_installed(db,[kind])
    for router in [training.router,evaluation.router]:
        client.app.include_router(router,prefix="/api/v1")
    root="/api/v1/lifecycle/"
    options=client.get(root+"training-options").json()
    p=next(x for x in options["presets"] if x["kind"]==kind)
    assert p.get("version_id"),p
    endpoint,manifest=create(client,kind)
    response=client.post(endpoint+"/import",files=package(manifest,all_types=True))
    assert response.status_code==201,response.text
    _,size,norm,_=tuning.SPECS.get(kind,(None,224,"imagenet",2))
    frozen=client.post(endpoint+"/revisions",json={"version":"v2026.1","preprocess":{"input_size":size,"normalization":norm}})
    assert frozen.status_code==201,frozen.text
    revision=frozen.json()["id"]
    assert p["model_id"] in client.get(endpoint).json()["revisions"][0]["training_models"]
    body=dict(name=device.upper()+" test",device=device,model_id=p["model_id"],dataset_revision_id=revision,
              base_version_id=p["version_id"],preset_kind=kind,mode=mode,batch_size=2,epochs=1)
    params=dict(kind=kind,model_id=p["model_id"],base_version_id=p["version_id"],preset_kind=kind)
    response=client.get(root+"training-data",params=params)
    assert response.status_code==200,response.text
    assert [entry["id"] for entry in response.json()["items"]]==[revision]
    assert client.get(root+"training-data",params={**params,"kind":"fine_tissue"}).json()=={"items":[]}
    assert client.get(root+"training-data",params={**params,"base_version_id":"missing"}).status_code==422
    assert client.post(root+"training",json={**body,"mode":"scratch","base_version_id":None}).status_code==422
    if kind=="nuclei_segmentation":
        assert client.post(root+"training",json={**body,"mode":"full"}).status_code==422
    response=client.post(root+"training",json=body)
    assert response.status_code==202,response.text
    run=response.json()
    assert run["state"]=="queued"
    with sessions() as queue:
        assert loop.claim_training(queue).id==run["id"]
    lifecycle_training.run_versioned_training(run["id"])
    db.expire_all()
    result=client.get(root+"training/"+run["id"]).json()
    assert result["state"]=="succeeded",result.get("error")
    info=result["metrics"]
    assert info["best_epoch"]==1 and info["validation"]["samples"]==info["baseline"]["samples"]==2
    v=db.get(ModelVersion,result["model_version_id"])
    assert v.status=="pending_evaluation" and v.id!=p["version_id"]
    assert v.params_json["base_weights_sha256"]==p["sha256"]
    assert sha(v.weights_path)==info["weights_sha256"]
    assert sha(local_presets.root()/kind/local_presets.WEIGHT)==p["sha256"]
    before=torch.load(v.params_json["initial_checkpoint_path"],weights_only=True)["state_dict"]
    after=torch.load(v.weights_path,weights_only=True)["state_dict"]
    changed=[k for k in after if not torch.equal(after[k],before[k])]
    assert changed
    head=tuning.HEADS.get(v.params_json["arch"],("fc.",))
    assert any(k.startswith(head) for k in changed)
    assert (mode=="head")==all(k.startswith(head) for k in changed)
    del before,after
    assert result["config"]["device"] == device
    loop.heartbeat(db)
    assert check_version(db,v.id)["real_forward_pass"]
    response=client.post(root+"evaluations",json={"device":device,"accuracy":0,"macro_f1":0,"psnr":0,"max_mae":1,"max_regression":1,"mean_iou":0,"mean_dice":0,"typed_pixel_accuracy":0,"model_version_id":v.id,"dataset_revision_id":revision,"min_samples":2})
    assert response.status_code==202,response.text
    assert lifecycle_evaluation.process_next_evaluation(device)
    db.expire_all()
    ev=client.get(root+"evaluations/"+response.json()["id"]).json()
    assert ev["state"] in ("passed","rejected"),ev.get("error")
    assert ev["result"]["test_samples"]==ev["result"]["baseline"]["samples"]==2
    print(kind,mode,"changed tensors",len(changed),info["score_key"],"validation delta",info["delta"],"test gate",ev["state"])

    if mode=="head":
        from app.routers import lifecycle_releases,portal
        from test_model_releases import demo
        demo(db,tmp_path)
        for router in [lifecycle_releases.router,portal.router]:
            client.app.include_router(router,prefix="/api/v1")
        req=client.post(root+"releases",json=dict(kind=kind,model_version_id=v.id,evaluation_id=ev["id"]))
        assert ev["state"]=="passed",ev["result"]["gates"]
        assert req.status_code==201,req.text
        url=root+"releases/"+req.json()["id"]
        data={"expected_generation":0}
        assert client.post(url+"/publish",json=data).status_code==409
        for step in ("approve","list"):
            res=client.post(url+"/"+step)
            assert res.status_code==200,res.text
        preview="/api/v1/portal/preview/"+req.json()["id"]
        assert client.get(preview).status_code==404
        res=client.post(url+"/publish",json=data)
        assert res.status_code==200,res.text
        saved=client.get(preview).json()
        assert saved["model_version_id"]==v.id and saved["synthetic"]
        assert saved["image"].startswith("data:image/png;") and (saved["scores"] or saved["prediction"])
        assert client.post(url+"/rollback",json={"expected_generation":1}).status_code==200
        assert client.get(preview).status_code==404
