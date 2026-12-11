"""Legacy list/detail versions follow saved result provenance, without rewriting history."""
from app.models.entities import Job
from app.services.jobview import job_brief, job_result


def test_saved_algorithm_is_used_consistently_without_mutating_legacy_row():
    actual="hovernext-lizard-mitosis-tiny@cpu256-center224-v1"
    job=Job(id="test",kind="nuclei_segmentation",state="succeeded",algorithm_version="1.0.0",input_json={"app_version":"1.0.0"},result_json={"algorithm_version":actual})
    assert job_brief(job)["algorithm_version"]==actual
    assert job_result(job)["algorithm_version"]==actual
    assert job_brief(job)["application_version"]=="1.0.0"
    assert job.algorithm_version=="1.0.0"


def test_queued_platform_version_is_not_presented_as_algorithm():
    job=Job(id="test",kind="virtual_shg",state="queued",algorithm_version="1.0.0",input_json={"app_version":"1.0.0"})
    assert job_brief(job)["algorithm_version"] is None
    assert job_brief(job)["application_version"]=="1.0.0"
    job.algorithm_version="verified-special-algorithm-v2"
    assert job_brief(job)["algorithm_version"]=="verified-special-algorithm-v2"
