"""Synthetic fixtures verify file handling, data isolation and real API behavior."""
import io
import json
import zipfile

from PIL import Image
import pytest
from sqlalchemy import select
from app.models.entities import DatasetItem, MLModel
from app.models.lifecycle import ModelProfile
from test_dataset_lifecycle import lifecycle_app

ROOT = "/api/v1/lifecycle/datasets"
PAIRS = ("virtual_shg", "virtual_her2")
CLASS = ("tissue_semantic", "tumor_heatmap")


def create(client, kind):
    categories = client.get("/api/v1/lifecycle/categories").json()["items"]
    keys = next(c["classes"] for c in categories if c["kind"] == kind)
    schema = ["normal","tumor"] if kind in CLASS else keys
    src = {"source":"Software test","license":"synthetic"}
    info = dict(name=kind, kind=kind, description="Test only", version="v2026.1",
                label_schema=schema, data_type="patch", source_info=src)
    response = client.post(ROOT, json=info)
    assert response.status_code == 201, response.text
    return ROOT+"/"+response.json()["id"], dict(schema_version=2, version=info["version"], kind=kind,
        data_type="patch", classes=schema, provenance=src, samples=[])


def package(manifest, fault=None, all_types=False):
    out = io.BytesIO()
    kind = manifest["kind"]
    manifest["samples"] = []
    with zipfile.ZipFile(out,"w") as z:
        for index in range(6):
            sid = f"s{index}"
            path = "images/"+sid+".png"
            row = dict(id=sid, image=path, group_id=f"g{index}", split=("train","val","test")[index//2])
            buf = io.BytesIO()
            Image.new("RGB",(48,48),(index*30,50,60)).save(buf,"PNG")
            z.writestr(path,buf.getvalue())
            if kind in CLASS:
                row["label"] = manifest["classes"][index%2]
            elif kind in PAIRS:
                row["paired_image"]="pairs/"+sid+".png"
                buf=io.BytesIO()
                Image.new("L" if kind=="virtual_shg" else "RGB",(48,48),index+10).save(buf,"PNG")
                z.writestr(row["paired_image"],buf.getvalue())
            else:
                row["annotation"]="cells/"+sid+".json"
                z.writestr(row["annotation"],json.dumps({"sample_id":sid,"instances":[
                    {"type":name,"points":[[1+i*6,1],[5+i*6,5],[2+i*6,24]]}
                    for i,name in enumerate(manifest["classes"] if all_types else manifest["classes"][:1])]}))
            manifest["samples"].append(row)
        if fault:
            fault(manifest)
        z.writestr("manifest.json",json.dumps(manifest))
    return {"file":("samples.zip",out.getvalue(),"application/zip")}


@pytest.mark.parametrize("kind",[*CLASS,*PAIRS,"nuclei_segmentation"])
def test_full_import_and_previews(lifecycle_app,kind):
    client,db,user=lifecycle_app
    endpoint, manifest=create(client,kind)
    if kind in CLASS:
        model=MLModel(key=kind,task="classification",name="CPU classifier")
        db.add(model);db.flush()
        db.add(ModelProfile(model_id=model.id,kind=kind,adapter="resnet18",
               contract={"training_modes":["scratch"],"input_size":32,"normalization":"imagenet"}))
        db.commit()
    result=client.post(endpoint+"/import",files=package(manifest))
    assert result.status_code==201, result.text
    assert result.json()["validation"]["state"]=="ready"
    detail=client.get(endpoint).json()
    assert detail["description"]=="Test only" and detail["item_count"]==6
    assert detail["matching"]["can_train"] == (kind in CLASS)
    page=client.get(endpoint+"/samples?offset=1&limit=2").json()
    assert page["total"]==6 and len(page["items"])==2
    item=page["items"][0]
    assert item["sample_id"].startswith("s") and item["width"]==48
    image=endpoint+"/samples/"+item["id"]+"/preview"
    original=client.get(image)
    assert Image.open(io.BytesIO(original.content)).size==(48,48)
    if kind not in CLASS:
        target=client.get(image+"?annotated=true")
        assert target.status_code==200 and target.content!=original.content
        assert item["target"].endswith(".png" if kind in PAIRS else ".json")
    prep={"input_size":32,"normalization":"imagenet"} if kind in CLASS else {}
    frozen=client.post(endpoint+"/revisions",json={"version":"v2026.1","preprocess":prep})
    assert frozen.status_code==201, frozen.text
    assert bool(client.get(endpoint).json()["revisions"][0]["training_models"])==(kind in CLASS)
    assert client.post(endpoint+"/import",files=package(manifest)).status_code==422
    assert client.get(endpoint).json()["item_count"]==6
    user.is_superuser=False
    assert client.get(image).status_code==403


@pytest.mark.parametrize("field,value", [("id","s1"),("image","bad.png"),("group_id","g5"),
                                           ("label","unknown"),("split","other")])
def test_bad_manifest_rolls_back(lifecycle_app,field,value):
    client,db,_=lifecycle_app
    endpoint,manifest=create(client,"tissue_semantic")
    files=package(manifest,lambda d:d["samples"][0].update({field:value}))
    result=client.post(endpoint+"/import",files=files)
    assert result.status_code==422, result.text
    assert "s0" in result.text or "bad.png" in result.text
    assert not db.scalar(select(DatasetItem))
    assert client.get(endpoint).json()["item_count"]==0


def test_direct_batch_filenames_and_duplicate(lifecycle_app):
    client,db,_=lifecycle_app
    endpoint,_=create(client,"tissue_semantic")
    buf=io.BytesIO()
    Image.new("RGB",(40,40),"red").save(buf,"PNG")
    def batch(name):
        return client.post(endpoint+"/images",data={"label":"tumor","split":"train","group_id":"p1"},
            files=[("files",(name,buf.getvalue(),"image/png"))])
    first=batch("first.png")
    assert first.status_code==201 and first.json()["validation"]["state"]=="invalid"
    duplicate=batch("second.png")
    assert duplicate.status_code==422 and "second.png" in duplicate.text and "first.png" in duplicate.text
    assert batch("renamed.jpg").status_code==422
    assert client.get(endpoint).json()["item_count"]==1


@pytest.mark.parametrize("kind,path,expected", [
    ("virtual_shg","pairs/s1.png","配对图尺寸"),
    ("virtual_her2","pairs/s1.png","RGB"),
    ("nuclei_segmentation","cells/s1.json","sample_id"),
    ("nuclei_segmentation","cells/s1.json","越界"),
    ("tissue_semantic","images/s1.png","无法完整读取"),
])
def test_target_fault_names_file_and_rolls_back(lifecycle_app,kind,path,expected):
    client,db,_=lifecycle_app
    endpoint,manifest=create(client,kind)
    src=package(manifest)["file"][1]
    dst=io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(src)) as before, zipfile.ZipFile(dst,"w") as after:
        for name in before.namelist():
            data=before.read(name)
            if name==path:
                if kind in PAIRS:
                    buf=io.BytesIO()
                    Image.new("L",(11,11)).save(buf,"PNG")
                    data=buf.getvalue()
                elif name.endswith(".json"):
                    obj=json.loads(data)
                    if expected=="越界":
                        obj["instances"][0]["points"][0][0]=48
                    else:
                        obj["sample_id"]="s2"
                    data=json.dumps(obj)
                else:
                    data=b"invalid"
            after.writestr(name,data)
    result=client.post(endpoint+"/import",files={"file":("bad.zip",dst.getvalue(),"application/zip")})
    assert result.status_code==422 and expected in result.text and path in result.text, result.text
    assert not db.scalar(select(DatasetItem))


def test_missing_split_class_is_saved_but_not_freezable(lifecycle_app):
    client,db,_=lifecycle_app
    endpoint,manifest=create(client,"tissue_semantic")
    files=package(manifest,lambda d:d["samples"][5].update(label="normal"))
    result=client.post(endpoint+"/import",files=files)
    assert result.status_code==201 and result.json()["created"]==6
    report=result.json()["validation"]
    assert report["state"]=="invalid"
    assert any(e.get("split")=="test" and e.get("missing")==["tumor"] for e in report["errors"])
    assert client.post(endpoint+"/revisions",json={"version":"v1","preprocess":{}}).status_code==422


@pytest.mark.parametrize("previous", [[], ["normal", "tumor"]])
@pytest.mark.parametrize("source", ["folders", "manifest"])
def test_first_import_discovers_custom_labels_and_freezes(lifecycle_app, previous, source):
    client, db, _ = lifecycle_app
    draft = dict(name="Custom", kind="tissue_semantic", version="v1", label_schema=previous)
    response = client.post(ROOT, json=draft)
    assert response.status_code == 201
    endpoint = ROOT + "/" + response.json()["id"]
    labels = ["上皮", "间质"]
    manifest = dict(schema_version=2, kind=draft["kind"], data_type="patch", classes=labels, version="v1")
    files = package(manifest, lambda d: d.pop("classes"))
    if source == "folders":
        with zipfile.ZipFile(io.BytesIO(files["file"][1])) as z:
            files = [("files", ("data/{split}/{label}/{id}.png".format(**sample), z.read(sample["image"])))
                     for sample in manifest["samples"]]
    result = client.post("/api/v1/lifecycle/dataset-packages", data={"dataset_id": response.json()["id"]}, files=files)
    assert result.status_code == 201, result.text
    assert result.json()["validation"]["state"] == "ready"
    assert client.get(endpoint).json()["label_schema"] == labels
    assert client.post(endpoint + "/revisions", json={"version":"v1"}).status_code == 201
    extra = [("files", ("data/train/未知/more.png", b"broken"))]
    result = client.post("/api/v1/lifecycle/dataset-packages", data={"dataset_id":response.json()["id"]}, files=extra)
    assert result.status_code == 422 and "未知" in result.text
    assert client.get(endpoint).json()["item_count"] == 6


@pytest.mark.parametrize("bad_key", ["missing", "unknown", "blank"])
def test_label_errors_identify_image_and_keep_draft_empty(lifecycle_app, bad_key):
    client, _, _ = lifecycle_app
    draft = dict(name="Custom", kind="tissue_semantic", version="v1")
    endpoint = ROOT + "/" + client.post(ROOT, json=draft).json()["id"]
    manifest = dict(schema_version=2, kind=draft["kind"], data_type="patch", classes=["a", "b"], version="v1")
    def change(data):
        row = data["samples"][1]
        if bad_key == "missing":
            row.pop("label")
        else:
            row["label"] = "c" if bad_key == "unknown" else " "
    result = client.post(endpoint + "/import", files=package(manifest, change))
    assert result.status_code == 422 and "images/s1.png" in result.text and "label" in result.text
    saved = client.get(endpoint).json()
    assert saved["item_count"] == 0 and saved["label_schema"] == []


def test_unlabelled_folder_and_tumor_target(lifecycle_app):
    client, _, _ = lifecycle_app
    draft = dict(name="Batch", kind="tumor_heatmap", version="v1")
    for path, expected in [("train/blank.png", "blank.png"), ("train/other/blank.png", "tumor")]:
        result = client.post("/api/v1/lifecycle/dataset-packages", data={"draft": json.dumps(draft)},
                             files=[("files", (path, b"invalid"))])
        assert result.status_code == 422 and expected in result.text
        assert client.get(ROOT).json()["items"] == []


def test_name_conflicts_include_trash_and_allow_own_name(lifecycle_app):
    client, _, _ = lifecycle_app
    payload = dict(name="  Batch A  ", kind="tissue_semantic", version="v1", label_schema=["normal","tumor"])
    first = client.post(ROOT, json=payload)
    assert first.status_code == 201 and first.json()["name"] == "Batch A"
    endpoint = ROOT + "/" + first.json()["id"]
    assert client.patch(endpoint, json=payload).status_code == 200
    assert client.post(ROOT, json={**payload, "name":"  "}).status_code == 422
    same = {**payload, "name":" batch a"}
    assert client.post(ROOT, json=same).status_code == 409
    second = client.post(ROOT, json={**payload, "name":"B"}).json()
    assert client.patch(ROOT + "/" + second["id"], json=payload).status_code == 409
    assert client.get(ROOT + "/" + second["id"]).json()["name"] == "B"
    for action in ("archive", "trash"):
        assert client.post(endpoint + "/" + action, json={"archived": True}).status_code == 200
        assert client.post(ROOT, json=same).status_code == 409


@pytest.mark.parametrize("tasks", [CLASS, PAIRS])
def test_same_name_and_version_keep_task_files_separate(lifecycle_app, tasks):
    client, db, _ = lifecycle_app
    paths = []
    for kind in tasks:
        labels = ["normal", "tumor"] if kind in CLASS else []
        draft = dict(name="Batch A", kind=kind, version="v1", label_schema=labels)
        result = client.post(ROOT, json=draft)
        assert result.status_code == 201, result.text
        dataset_id = result.json()["id"]
        endpoint = ROOT + "/" + dataset_id
        assert client.post(ROOT, json={**draft, "name": " batch A "}).status_code == 409
        manifest = dict(schema_version=2, kind=kind, data_type="patch", classes=labels, version="v1")
        assert client.post(endpoint+"/import", files=package(manifest)).status_code == 201
        version = client.post(endpoint+"/revisions", json={"version": "v1"})
        assert version.status_code == 201, version.text
        paths.append(set(db.scalars(select(DatasetItem.image_path).where(DatasetItem.dataset_id == dataset_id))))
        assert client.patch(endpoint, json={**draft, "name": "Edited"}).status_code == 200
    assert len(paths[0]) == len(paths[1]) == 6 and paths[0].isdisjoint(paths[1])
    rows = client.get(ROOT, params={"compact": True}).json()["items"]
    assert {(row["name"], row["kind"]) for row in rows} == {("Edited", kind) for kind in tasks}


def test_legacy_names_belong_only_to_default_task(lifecycle_app):
    from app.models.entities import Dataset
    client, db, _ = lifecycle_app
    db.add(Dataset(name="Legacy", task_type="classification", created_by="admin"))
    db.commit()
    draft = dict(name="legacy", kind="tissue_semantic", version="v1", label_schema=["normal","tumor"])
    assert client.post(ROOT, json=draft).status_code == 409
    assert client.post(ROOT, json={**draft, "kind": "tumor_heatmap"}).status_code == 201


def test_optional_provenance_and_version_snapshots(lifecycle_app):
    client, _, _ = lifecycle_app
    payload = dict(name="My patches", kind="tissue_semantic", version="v1", label_schema=["normal","tumor"])
    endpoint = ROOT + "/" + client.post(ROOT, json=payload).json()["id"]
    manifest = dict(schema_version=2, kind=payload["kind"], data_type="patch", version="v1",
                    classes=payload["label_schema"])
    invalid = client.post(endpoint+"/import", files=package({**manifest,"version":"v2"}))
    assert invalid.status_code == 422
    result = client.post(endpoint+"/import", files=package(manifest))
    assert result.status_code == 201 and result.json()["validation"]["state"] == "ready"
    first = client.post(endpoint+"/revisions", json={"version":"v1"})
    assert first.status_code == 201 and not first.json()["validation"]["source"].get("license")
    assert client.post(endpoint+"/revisions", json={"version":"v1"}).status_code == 409
    assert client.patch(endpoint, json={**payload, "source_info":{"source":"local lab"}}).status_code == 200
    assert client.post(endpoint+"/revisions", json={"version":"v2"}).status_code == 201
    versions = {r["version"]:r for r in client.get(endpoint).json()["revisions"]}
    assert not versions["v1"]["validation"]["source"].get("source")
    assert versions["v2"]["validation"]["source"]["source"] == "local lab"
    assert versions["v1"]["manifest_sha256"] == first.json()["manifest_sha256"]


def test_zip_provenance_survives_edit_and_conflicts_are_rejected(lifecycle_app):
    client, _, _ = lifecycle_app
    payload = dict(name="Package", kind="tissue_semantic", version="v1", label_schema=["normal","tumor"])
    endpoint = ROOT + "/" + client.post(ROOT, json=payload).json()["id"]
    manifest = dict(schema_version=2, kind=payload["kind"], data_type="patch", version="v1",
                    classes=payload["label_schema"], provenance={"source":"lab","license":"research only"})
    assert client.post(endpoint+"/import", files=package(manifest)).status_code == 201
    edit = client.patch(endpoint, json={**payload,"description":"new"})
    assert edit.json()["source_info"]["license"] == "research only"
    assert edit.json()["source_info"]["source"] == "lab"
    manifest["provenance"]["license"] = "different"
    conflict = client.post(endpoint+"/import", files=package(manifest))
    assert conflict.status_code == 422 and "provenance.license" in conflict.text


def test_old_dataset_api_cannot_bypass_name_check(lifecycle_app):
    from app.routers.datasets import router
    client, _, _ = lifecycle_app
    client.app.include_router(router, prefix="/api/v1")
    old = "/api/v1/datasets"
    assert client.post(ROOT, json={"name":"Test","kind":"tissue_semantic"}).status_code == 201
    assert client.post(old, json={"name":" TEST"}).status_code == 409
    row = client.post(old, json={"name":"Another"}).json()
    assert client.patch(old+"/"+row["id"], json={"name":"test"}).status_code == 409
