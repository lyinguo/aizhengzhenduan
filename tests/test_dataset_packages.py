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
