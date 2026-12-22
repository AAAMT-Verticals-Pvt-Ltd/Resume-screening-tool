import hashlib
import hmac
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from threading import Lock

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

PROJECT_ROOT = Path(__file__).resolve().parent
DATA_DIR = PROJECT_ROOT / "data"
DB_PATH = DATA_DIR / "app.db"
FIRST_LOGIN_FILE = DATA_DIR / "FIRST_LOGIN.txt"

SESSION_COOKIE = "session"
SESSION_HOURS = 12
PASSWORD_ITERATIONS = 200_000
MIN_PASSWORD_LENGTH = 8
MAX_FAILED_LOGINS = 5
LOCKOUT_SECONDS = 5 * 60

failed_logins = {}
failed_logins_lock = Lock()


@contextmanager
def db():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
        connection.commit()
    finally:
        connection.close()


def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode(), salt, PASSWORD_ITERATIONS
    )
    return f"pbkdf2${PASSWORD_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password, stored):
    try:
        _, iterations, salt_hex, digest_hex = stored.split("$")
    except ValueError:
        return False
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode(), bytes.fromhex(salt_hex), int(iterations)
    )
    return hmac.compare_digest(digest.hex(), digest_hex)


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def init_db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                is_admin INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                expires_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS jobs (
                job_id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                kind TEXT NOT NULL,
                created_at REAL NOT NULL
            );
        """)
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (time.time(),))

        has_users = conn.execute("SELECT 1 FROM users LIMIT 1").fetchone()
        if not has_users:
            username = os.getenv("ADMIN_USERNAME", "admin")
            password = os.getenv("ADMIN_PASSWORD")
            if not password:
                password = secrets.token_urlsafe(9)
                FIRST_LOGIN_FILE.write_text(
                    f"First admin login\nUsername: {username}\nPassword: {password}\n\n"
                    "Log in, change this password, then delete this file.\n",
                    encoding="utf-8",
                )
                print(
                    f"\n*** Admin account created. Username: {username}  "
                    f"Password: {password} (also saved in {FIRST_LOGIN_FILE}) ***\n"
                )
            conn.execute(
                "INSERT INTO users (username, password_hash, is_admin, created_at) "
                "VALUES (?, ?, 1, ?)",
                (username, hash_password(password), time.time()),
            )


def public_user(row):
    return {
        "id": row["id"],
        "username": row["username"],
        "is_admin": bool(row["is_admin"]),
        "created_at": row["created_at"],
    }


def current_user(request: Request):
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=401, detail="Please log in")

    with db() as conn:
        row = conn.execute(
            "SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id "
            "WHERE sessions.token_hash = ? AND sessions.expires_at > ?",
            (hash_token(token), time.time()),
        ).fetchone()

    if not row:
        raise HTTPException(status_code=401, detail="Session expired, please log in again")
    return public_user(row)


def admin_user(user=Depends(current_user)):
    if not user["is_admin"]:
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


def record_job(job_id, user_id, kind):
    with db() as conn:
        conn.execute(
            "INSERT INTO jobs (job_id, user_id, kind, created_at) VALUES (?, ?, ?, ?)",
            (job_id, user_id, kind, time.time()),
        )


def user_owns_job(job_id, user_id):
    with db() as conn:
        return conn.execute(
            "SELECT 1 FROM jobs WHERE job_id = ? AND user_id = ?",
            (job_id, user_id),
        ).fetchone() is not None


def validate_new_password(password):
    if len(password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Password must be at least {MIN_PASSWORD_LENGTH} characters",
        )


router = APIRouter()


class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


class CreateUserRequest(BaseModel):
    username: str = Field(min_length=3, max_length=50, pattern=r"^[A-Za-z0-9._-]+$")
    password: str
    is_admin: bool = False


class ResetPasswordRequest(BaseModel):
    password: str


@router.post("/auth/login")
def login(body: LoginRequest, request: Request, response: Response):
    key = f"{request.client.host if request.client else ''}:{body.username.lower()}"

    with failed_logins_lock:
        attempts, locked_until = failed_logins.get(key, (0, 0))
        if locked_until > time.time():
            wait = int(locked_until - time.time()) // 60 + 1
            raise HTTPException(
                status_code=429,
                detail=f"Too many failed attempts. Try again in {wait} minute(s).",
            )

    with db() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?", (body.username.strip(),)
        ).fetchone()

    if not row or not verify_password(body.password, row["password_hash"]):
        with failed_logins_lock:
            attempts += 1
            locked_until = (
                time.time() + LOCKOUT_SECONDS if attempts >= MAX_FAILED_LOGINS else 0
            )
            failed_logins[key] = (0 if locked_until else attempts, locked_until)
        raise HTTPException(status_code=401, detail="Wrong username or password")

    with failed_logins_lock:
        failed_logins.pop(key, None)

    token = secrets.token_urlsafe(32)
    with db() as conn:
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
            (hash_token(token), row["id"], time.time() + SESSION_HOURS * 3600),
        )

    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=SESSION_HOURS * 3600,
        httponly=True,
        samesite="lax",
        secure=request.url.scheme == "https",
    )
    return public_user(row)


@router.post("/auth/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        with db() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_token(token),))
    response.delete_cookie(SESSION_COOKIE)
    return {"status": "logged_out"}


@router.get("/auth/me")
def me(user=Depends(current_user)):
    return user


@router.post("/auth/change-password")
def change_password(body: ChangePasswordRequest, user=Depends(current_user)):
    with db() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not verify_password(body.current_password, row["password_hash"]):
            raise HTTPException(status_code=400, detail="Current password is wrong")
        validate_new_password(body.new_password)
        conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (hash_password(body.new_password), user["id"]),
        )
    return {"status": "password_changed"}


@router.get("/admin/users")
def list_users(admin=Depends(admin_user)):
    with db() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY created_at").fetchall()
    return [public_user(row) for row in rows]


@router.post("/admin/users", status_code=201)
def create_user(body: CreateUserRequest, admin=Depends(admin_user)):
    validate_new_password(body.password)
    try:
        with db() as conn:
            cursor = conn.execute(
                "INSERT INTO users (username, password_hash, is_admin, created_at) "
                "VALUES (?, ?, ?, ?)",
                (body.username, hash_password(body.password), int(body.is_admin), time.time()),
            )
            row = conn.execute(
                "SELECT * FROM users WHERE id = ?", (cursor.lastrowid,)
            ).fetchone()
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=400, detail="That username is already taken")
    return public_user(row)


@router.delete("/admin/users/{user_id}")
def delete_user(user_id: int, admin=Depends(admin_user)):
    if user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="You cannot delete your own account")
    with db() as conn:
        deleted = conn.execute("DELETE FROM users WHERE id = ?", (user_id,)).rowcount
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    if not deleted:
        raise HTTPException(status_code=404, detail="User not found")
    return {"status": "deleted"}


@router.post("/admin/users/{user_id}/reset-password")
def reset_password(user_id: int, body: ResetPasswordRequest, admin=Depends(admin_user)):
    validate_new_password(body.password)
    with db() as conn:
        updated = conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (hash_password(body.password), user_id),
        ).rowcount
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    if not updated:
        raise HTTPException(status_code=404, detail="User not found")
    return {"status": "password_reset"}
