"""Add AMD devices to the resolved, private single-host Compose configuration."""
from copy import deepcopy


# A process can only see its assigned render node. PyTorch indexes it as cuda:0.
KINDS = ("tissue_semantic,tumor_heatmap,lung_segmentation,virtual_her2,virtual_shg,"
         "fine_tissue,nuclei_segmentation,tissue_mask,patch_index,similar_patches")


def configure(services, image):
    names = []
    for index, node in enumerate(range(128, 132)):
        name = f"worker-gpu{index}"
        base = services["worker-native"]
        worker = {k:deepcopy(base[k]) for k in ("networks","volumes","environment","depends_on") if k in base}
        render = f"/dev/dri/renderD{node}"
        cmd = ["--device","cuda","--name",name,"--kinds",KINDS,"--mixed-scopes"]
        worker.update(image=image, entrypoint=["python3","-m","app.worker"], command=cmd,
                      devices=["/dev/kfd:/dev/kfd", f"{render}:{render}"], group_add=["video"],
                      security_opt=["no-new-privileges"], cpus=4, mem_limit="5g",
                      restart="unless-stopped")
        worker["environment"].update(OMP_NUM_THREADS="2", MKL_NUM_THREADS="2", HIP_VISIBLE_DEVICES="0")
        services[name] = worker
        names.append(name)
    return names
