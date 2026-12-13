"""Add AMD devices to the resolved, private single-host Compose configuration."""
from copy import deepcopy


# A process can only see its assigned render node. PyTorch indexes it as cuda:0.
GROUPS = (
    (128, False, "tissue_semantic,tumor_heatmap"),
    (129, True, "virtual_shg"),
    (130, True, "fine_tissue,virtual_her2"),
    (131, False, "lung_segmentation,virtual_her2,virtual_shg,fine_tissue,tissue_semantic,tumor_heatmap"),
)


def configure(services, image):
    names = []
    for index, (node, streaming, kinds) in enumerate(GROUPS):
        name = f"worker-gpu{index}"
        base = services["worker-native"]
        worker = {k:deepcopy(base[k]) for k in ("networks","volumes","environment","depends_on") if k in base}
        render = f"/dev/dri/renderD{node}"
        cmd = ["--device","cuda","--name",name,"--kinds",kinds]
        if streaming:
            cmd.append("--streaming-only")
        worker.update(image=image, entrypoint=["python3","-m","app.worker"], command=cmd,
                      devices=["/dev/kfd:/dev/kfd", f"{render}:{render}"], group_add=["video"],
                      security_opt=["no-new-privileges"], cpus=4, mem_limit="5g" if streaming else "4g",
                      restart="unless-stopped")
        worker["environment"].update(OMP_NUM_THREADS="2", MKL_NUM_THREADS="2", HIP_VISIBLE_DEVICES="0")
        services[name] = worker
        names.append(name)
    return names
