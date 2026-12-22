import io
import json
import re
import time

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from auth import db

HISTORY_COLUMNS = {
    "title": "TEXT",
    "threshold": "REAL",
    "status": "TEXT",
    "jd_count": "INTEGER",
    "resume_count": "INTEGER",
    "shortlisted_count": "INTEGER",
    "results_json": "TEXT",
    "completed_at": "REAL",
    "must_have_json": "TEXT",
}


def init_history():
    with db() as conn:
        existing = {row["name"] for row in conn.execute("PRAGMA table_info(jobs)")}
        for column, column_type in HISTORY_COLUMNS.items():
            if column not in existing:
                conn.execute(f"ALTER TABLE jobs ADD COLUMN {column} {column_type}")


def start_job(job_id, title, threshold, jd_count, resume_count, must_have=()):
    with db() as conn:
        conn.execute(
            "UPDATE jobs SET title = ?, threshold = ?, status = 'processing', "
            "jd_count = ?, resume_count = ?, must_have_json = ? WHERE job_id = ?",
            (title, threshold, jd_count, resume_count, json.dumps(list(must_have)), job_id),
        )


def finish_job(job_id, status, groups):
    shortlisted = sum(
        1 for group in groups for result in group["results"] if result.get("matched")
    )
    with db() as conn:
        conn.execute(
            "UPDATE jobs SET status = ?, shortlisted_count = ?, results_json = ?, "
            "completed_at = ? WHERE job_id = ?",
            (status, shortlisted, json.dumps(groups), time.time(), job_id),
        )


def list_jobs(user_id):
    with db() as conn:
        rows = conn.execute(
            "SELECT job_id, kind, title, threshold, status, jd_count, resume_count, "
            "shortlisted_count, created_at, completed_at FROM jobs "
            "WHERE user_id = ? AND title IS NOT NULL ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def get_job(job_id):
    with db() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
    if not row:
        return None
    job = dict(row)
    job["groups"] = json.loads(job.pop("results_json") or "[]")
    job["must_have"] = json.loads(job.pop("must_have_json") or "[]")
    return job


def delete_job(job_id):
    with db() as conn:
        conn.execute("DELETE FROM jobs WHERE job_id = ?", (job_id,))


# ---------- Excel export ----------

EXCEL_HEADERS = [
    ("Rank", 7),
    ("Candidate Name", 24),
    ("Email", 30),
    ("Phone", 18),
    ("Years of Experience", 12),
    ("Resume File", 32),
    ("Score", 8),
    ("Skills /40", 10),
    ("Experience /30", 12),
    ("Qualifications /30", 14),
    ("Core Requirement", 20),
    ("Core Met", 10),
    ("Shortlisted", 12),
    ("Must-have Missing", 22),
    ("Matching Skills", 40),
    ("Missing Skills", 40),
    ("Reason / Error", 70),
    ("Career Gaps", 34),
    ("Interview Questions", 90),
]

HEADER_FILL = PatternFill("solid", fgColor="4F46E5")
SHORTLISTED_FILL = PatternFill("solid", fgColor="DCFCE7")
FAILED_FILL = PatternFill("solid", fgColor="FEF3C7")


def sheet_title(name, used):
    base = re.sub(r"[\[\]:*?/\\]", "_", name.rsplit(".", 1)[0])[:28] or "Results"
    title, n = base, 2
    while title.lower() in used:
        title = f"{base[:25]}_{n}"
        n += 1
    used.add(title.lower())
    return title


def result_row(rank, result):
    if result.get("status") == "failed":
        return [rank, "", "", "", "", result["filename"], "", "", "", "", "", "",
                "Failed", "", "", "", result.get("error", ""), "", ""]

    comparison = result.get("comparison", {})
    candidate = comparison.get("candidate") or {}
    breakdown = comparison.get("score_breakdown") or {}
    return [
        rank,
        candidate.get("name") or "",
        candidate.get("email") or "",
        candidate.get("phone") or "",
        candidate.get("years_experience"),
        result["filename"],
        result.get("score"),
        breakdown.get("skills_score"),
        breakdown.get("experience_score"),
        breakdown.get("qualifications_score"),
        comparison.get("core_requirement") or "",
        "Yes" if comparison.get("core_requirement_met") else "No",
        "Yes" if result.get("matched") else "No",
        ", ".join(comparison.get("must_have_missing") or []),
        ", ".join(comparison.get("matching_skills") or []),
        ", ".join(comparison.get("missing_skills") or []),
        comparison.get("reason") or "",
        "\n".join(comparison.get("career_gaps") or []),
        "\n".join(
            f"{number}. {question}"
            for number, question in enumerate(comparison.get("interview_questions") or [], start=1)
        ),
    ]


def build_excel(groups):
    workbook = Workbook()
    workbook.remove(workbook.active)
    used_titles = set()

    for group in groups:
        sheet = workbook.create_sheet(sheet_title(group["job_description"], used_titles))
        sheet.append([header for header, _ in EXCEL_HEADERS])

        for index, (_, width) in enumerate(EXCEL_HEADERS, start=1):
            cell = sheet.cell(row=1, column=index)
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = HEADER_FILL
            cell.alignment = Alignment(vertical="center", wrap_text=True)
            sheet.column_dimensions[get_column_letter(index)].width = width

        ranked = sorted(group["results"], key=lambda r: r.get("score", -1), reverse=True)
        for rank, result in enumerate(ranked, start=1):
            sheet.append(result_row(rank, result))
            fill = (
                FAILED_FILL if result.get("status") == "failed"
                else SHORTLISTED_FILL if result.get("matched")
                else None
            )
            for cell in sheet[sheet.max_row]:
                # Resume text is untrusted; openpyxl would store "=..." as a live formula.
                if isinstance(cell.value, str) and cell.value.startswith("="):
                    cell.data_type = "s"
                cell.alignment = Alignment(vertical="top", wrap_text=True)
                if fill:
                    cell.fill = fill

        sheet.freeze_panes = "C2"
        sheet.auto_filter.ref = sheet.dimensions

    if not workbook.sheetnames:
        workbook.create_sheet("Results")

    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()
