---
name: coding-style
description: House coding style for Python FastAPI backends, Python data/ML pipelines and notebooks, and React/TypeScript frontends. Use whenever writing, reviewing, or refactoring code in these stacks so that new code matches the existing project structure, naming and idioms.
---

# Coding style

Apply this style when writing or editing Python backends, Python data/ML code, and React/TypeScript frontends in this codebase. It describes structure, naming and idioms only — no project-specific business logic.

When editing an existing file, the file wins. Quote style, semicolon use and indentation vary between projects; match what is already in the file rather than what this document says. When creating a new file, follow this document.

---

## 1. What holds everywhere

Keep lines short. Median non-blank line runs under 35 characters, the 90th percentile under 80, and fewer than 3% of lines exceed 100. There is no hard ceiling — lines are short because statements are small. One statement per line, one idea per statement, intermediate results bound to a name rather than chained.

f-strings for all string interpolation. Never `%` formatting, never `.format()`.

Comments explain why, provenance, or a caveat — not mechanics. Density sits around 2–6% of lines. One line, lowercase or sentence case, placed above the block it describes. When code is adapted from somewhere, leave the URL:

```python
# https://docs.example.org/reference/the-algorithm-this-was-adapted-from
```

Record decisions rather than restating the code:

```python
'''
    Payments and Transactions reference the account email instead of the user id,
    because cascade deletion is wrong here. A user can be deleted; their payment
    history cannot.
'''
```

Use `#####` banner rules to separate sections inside a long flat file — the app entrypoint, a CLI script. Not inside packages.

Constants go at module top in UPPER_SNAKE, directly under the imports and above everything else, with the unit in a trailing comment where it is not obvious:

```python
MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB
DEFAULT_TZ = ZoneInfo(CONFIG["TIMEZONE"])
DEFAULT_PAGE = 1
DEFAULT_LIMIT = 20
MAX_LIMIT = 100
```

Database columns default to `datetime.utcnow`; anything user-facing goes through a `current_time(tz=DEFAULT_TZ)` helper.

`if __name__ == '__main__':` with single quotes.

Every service gets a root health route returning a short literal — `{"status": "alive"}` or similar.

---

## 2. Python API backends

### 2.1 Choosing a layout

The flat layout is the default. Use it unless the project is async end to end or needs migrations.

```
app.py                  # FastAPI app, middleware, router registration, health route
cli.py                  # click CLI for operator tasks
routes/                 # one module per domain noun
    __init__.py         # empty
    auth.py  admin.py  onboarding.py  ...
utils/
    __init__.py         # empty
    const.py            # config as flat module constants
    logger.py           # setup_logging() + get_module_logger()
    middleware.py       # LoggingMiddleware, ErrorLoggingMiddleware
    utils.py            # auth helpers, hashing, time helpers
database/
    database.py         # engine, SessionLocal, Base, get_db
    models.py           # all models, one file
services/               # long-running out-of-process workers
```

The layered layout is for async-throughout projects with Alembic:

```
main.py                 # get_app() factory
pyproject.toml
alembic/
<package>/
    core/               # config, database, redis, cache, error, logging, dependencies
    middleware/
    routers/api/v1/     # auto-discovered; folder path becomes the URL prefix
    schema/             # ORM tables
    constants/          # one Enum per file
    utils/
```

Do not mix the two, and do not invent a third.

### 2.2 Config

Flat module-level constants read from a dotenv dict. No `pydantic-settings`, no `Settings` class, no `os.getenv` with silent defaults — a missing key should raise `KeyError` at import.

```python
import dotenv

CONFIG = dotenv.dotenv_values('.env')

JWT_SECRET = CONFIG['JWT_SECRET']
DB_USER = CONFIG['DB_USER']
DB_PASS = CONFIG['DB_PASS']
DB_HOST = CONFIG['DB_HOST']
DB_NAME = CONFIG['DB_NAME']
TOKEN_COST_PER_MILLION = float(CONFIG['TOKEN_COST_PER_MILLION'])
```

Align the `=` into a column when the names are similar in length:

```python
ASSET_DIR           = CONFIG["ASSET_DIR"]
OUTPUT_DIR          = CONFIG["OUTPUT_DIR"]
JWT_SECRET          = CONFIG["JWT_SECRET"]
```

`from utils.const import *` is the intended import for config and the one star import to keep. Everything else imports names explicitly.

In the layered layout, use Starlette's `Config` with casts and defaults instead:

```python
config = Config(".env")

DEBUG = config("DEBUG", cast=bool, default=False)
JWT_SECRET_KEY: Secret = config("JWT_SECRET", cast=Secret)
```

### 2.3 The app module

One `include_router` line per module in a block, then middleware, then CORS last. Origins always include the Vite dev port.

```python
app = FastAPI(openapi_url=None)

app.add_middleware(ErrorLoggingMiddleware)
app.add_middleware(LoggingMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=['http://localhost:5173', 'http://localhost'],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
```

For an internet-facing service, disable the auto docs with `openapi_url=None` and re-expose `/docs`, `/redoc` and `/openapi.json` as hand-written endpoints gated on a `DOCS_PASSWORD` comparison, raising 401 `'Invalid Credentials'` otherwise. Import `get_swagger_ui_html` and `get_redoc_html` when you do.

Startup logging is an 80-character rule around the service name:

```python
logger.info("=" * 80)
logger.info("<Service Name> Starting Up")
logger.info("=" * 80)
```

Use `lifespan` for startup and shutdown work, not the deprecated `@app.on_event`.

### 2.4 Route handlers

Every handler is `async def`. The body order does not vary: authorise, guard, query, assemble, return.

```python
@router.get('/member/{member_id}')
async def member_activity_history(
    member_id: int,
    token: TokenDetails = Depends(get_auth_user),
    db: Session = Depends(get_db)
):
    """
    Retrieve a member's activity history.

    Args:
        member_id (int): The member to look up.
        token (TokenDetails): The authentication token details of the caller.
        db (Session): The database session.

    Returns:
        list: One record per activity date.

    Raises:
        HTTPException:
            - If the member is not accessible to the caller.

    Permitted Roles:
        - admin
        - manager
    """
    check_role(token, ['admin', 'manager'])

    if not team:
        raise HTTPException(status_code=404, detail="Team not found or not accessible")

    result = db.execute(query).fetchall()

    res = []
    for r in result:
        res.append({'date': r[0], 'absent': r[1], 'remarks': r[2]})

    return res
```

Parameter order: path params, body model, `request`/`response`, `token`, `db`, `r` (redis).

Authorisation is a function call as the first statement of the body — `check_role(token, ['admin', 'manager'])` — not a dependency. It raises 403 internally.

Responses are plain dicts and lists. Do not use `response_model=`. There is no envelope; return the bare payload or a short ad-hoc dict:

```python
return {"message": "Members imported successfully"}
return {"status": "updated"}
return {"item_id": item.id}
```

Async jobs return the same pair every time:

```python
return {
    "message": "Reports are being generated. You will be notified once they are ready for download.",
    "status": "processing"
}
```

Success is an implicit 200 — do not set `status_code=201`. Error codes are used precisely: 400 bad input or ownership, 401 bad token, 403 no permission, 404 missing, 408 rate-limited login, 409 duplicate processing, 415 unsupported media, 422 missing credential, 500 internal.

`detail` strings are terse and written for a developer reading a log — `'USER NOT FOUND'`, `'Invalid password! Try again!'`, `"Too many consecutive failed attempts!"`. Keep that register; spell it correctly.

Guard clauses use the keyword form across multiple lines; `except` blocks use the two-argument positional form:

```python
raise HTTPException(status_code=404, detail="Team not found or not accessible")
raise HTTPException(500, f"Error extracting content: {e}")
```

Search and filter endpoints are `POST /<resource>/search` taking a `*SearchBody` pydantic model, not GET query params. Pagination is a helper returning a tuple, plus a sibling key in the response:

```python
def paginate(page: int, limit: int) -> tuple[int, int]:
    """Return (offset, limit) for pagination."""
    page = max(1, page)
    limit = min(max(1, limit), MAX_LIMIT)
    offset = (page - 1) * limit
    return offset, limit
```

```python
"pagination": {
    "page": body.page,
    "limit": limit,
    "total": total,
    "total_pages": (total + limit - 1) // limit if total else 0
},
```

URL paths are snake_case under a prefix matching the module name: `/reports/my_reports`, `/auth/my_details`, `/activity/team/summary/{team_id}`. The layered layout is the exception — there, paths are plural REST nouns derived from the folder tree and collection create is `PUT /`.

### 2.5 Auth

JWT HS256 via PyJWT, carried in an HttpOnly cookie named `Authorization`, with a Bearer header checked first:

```python
response.set_cookie(key="Authorization", value=user_token, secure=True, httponly=True, samesite="none")
```

`TokenDetails` is a small plain class built from the JWT payload inside `get_auth_user`. Roles are integers with a `ROLE_MAPPING` dict — always compare through the mapping, never against a bare integer literal.

Prefer a fixed `ACCESS_TOKEN_EXPIRY = 3600` and return `(token, expires_in)`.

### 2.6 Errors

Do not wrap handlers in try/except. Failures are guard clauses that raise immediately.

Reserve `try/except` for foreign I/O — file parsing, object storage, third-party APIs, per-row bulk import. The pattern is: mark the state column, commit, re-raise as `HTTPException` with the original error interpolated.

```python
try:
    output, usage = await extract_content(text)
    new_process.status = "extracted content"

except ExtractionError as e:
    new_process.status = "failed to extract content"
    db.commit()
    raise HTTPException(500, f"Error extracting content: {e}")
```

Bulk import endpoints share one recipe: read the `UploadFile`, open with `pd.ExcelFile`, assert the named sheet exists, check the required `cols`, loop rows in a per-row try/except appending to a `failed` list, and return either `{"message": "... imported successfully"}` or `{"message": "... imported with errors", "failed": failed}`.

In the layered layout, centralise so the client always sees `{"detail": {"error": "..."}}`:

```python
def raise_exception(status_code, message):
    raise HTTPException(
        status_code=status_code,
        detail=jsonable_encoder({"error": message})
    )
```

Domain exceptions are a flat module of empty classes mapped to HTTP codes at the router boundary:

```python
class NoTextInPDF(Exception):
    pass


class UnsupportedFormat(Exception):
    pass
```

### 2.7 Logging

One shared `utils/logger.py`: a `setup_logging()` factory, a `LogFormatter` that ANSI-colours the level name, a daily `TimedRotatingFileHandler` to `logs/<app>.log` plus an ERROR-only handler to `logs/<app>-error.log`, and a memoised `get_module_logger(module_name)`.

Every module opens with:

```python
# Import logging utilities
from utils.logger import logger, log_action, get_module_logger

# Get module logger
module_logger = get_module_logger(__name__)
```

Messages carry an uppercase prefix and bracketed tags:

```
REQUEST: [abc123] GET /items [User ID: 4]
RESPONSE: [abc123] [OK] 200 GET /items (0.031s)
ERROR [ValueError]: bad payload | Path: /items
ACTION: report generation queued
```

Level follows the status band: 500 and above is error, 400 and above is warning, otherwise info. Use `module_logger` inside handlers and services — not `print()`.

### 2.8 Database

`database/database.py` is short and the same in every project:

```python
SQLALCHEMY_DATABASE_URL = URL.create(
    drivername="postgresql+psycopg2",
    username=DB_USER, password=DB_PASS, host=DB_HOST, database=DB_NAME
)

engine = create_engine(SQLALCHEMY_DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
```

Build the URL with `URL.create`, never an f-string. Routes take `db: Session = Depends(get_db)`. Non-request code builds its own from `SessionLocal()`.

Models use classic `Column(...)` declarative, not 2.0 `Mapped[]`, unless the project is the async layered kind. One file, one class per table, `__tablename__` first with a blank line after it, `id` first, timestamps last:

```python
class Members(Base):
    __tablename__ = 'members'

    id = Column(Integer, primary_key=True, autoincrement=True)
    org_id = Column(Integer, ForeignKey("orgs.id"), index=True)
    team_id = Column(Integer, ForeignKey("teams.id"), index=True)
    reg_no = Column(String)
    name = Column(String)
    image = Column(TEXT)
    dob = Column(DateTime)
    meta = Column(JSON)
    created_ts = Column(DateTime, default=datetime.utcnow)
    edited_ts = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

Model class names are plural. Tables are snake_case. Timestamp columns are `created_ts` and `edited_ts` (or `updated_ts`). Entities that need room to grow carry a `meta = Column(JSON)` grab-bag as the extensibility hatch. Foreign keys are `Column(Integer, ForeignKey("x.id"), index=True)`. Cascades are spelled `cascade='all, delete, delete-orphan'`. Join tables are named `<A><B>Mapping`.

Document JSON column shapes with a bare triple-quoted string directly under the column:

```python
entries = Column(JSON)
'''
{
    <index>: {
        category_id: <category_id>,
        group_id: <group_id>,
        text: "",
        max_score: Y
    },
    ...
}
'''
```

Queries use `db.query(Model).filter(...).first()`, with `and_(...)` imported and used explicitly rather than chained filters. Multi-column selects go through `db.execute(query).fetchall()` and are indexed positionally. Conditional filters collect into a list, then splat:

```python
conditions = [models.Activity.member_id == member_id,
              models.Teams.org_id == token.org_id]
...
.where(and_(*conditions))
```

Serialise with a hand-written dict or list comprehension, `.isoformat() if x else None` per datetime field. Do not use pydantic `from_attributes`.

Migrations: none in the flat layout — schema comes from `Base.metadata.create_all(bind=engine)` behind a `cli.py --create_tables` flag. Alembic only in the layered layout, with async migrations and a star import of the schema package in `env.py` for autogenerate.

### 2.9 Imports and typing

Import order in route modules: fastapi, pydantic, `import database.models as models`, starlette responses, names from `utils.utils`, `get_db` from `database.database`, sqlalchemy, datetime, typing, stdlib last. Models are always aliased to `models` and accessed as `models.Members`.

Typing is FastAPI's dependency and validation syntax, not a contract. Annotate parameters; skip return annotations on handlers. In the layered layout annotate everything, and put the response model in the return annotation rather than `response_model=`:

```python
async def get_item_by_id(
        s: DBSessionDep,
        item_id: int,
) -> ItemModel:
```

Pydantic request models open with `model_config = ConfigDict(extra="forbid")` as the first line, then `Optional[...] = None` fields with `Field(..., description="...")`.

### 2.10 Docstrings

Route handlers get a docstring; utility functions mostly do not. The format is Google style — `Args`, `Returns`, `Raises` — plus a `Permitted Roles:` section listing the roles that pass `check_role`. When the project has a written API contract, cite it on the first line: `Spec: GET /items -> 200 { items: [...] }`.

### 2.11 Operational surface

Every project has a `Dockerfile` and a `docker-compose.yml`; the command is `uvicorn app:app --host 0.0.0.0 --port 8000`. READMEs are terse operator runbooks — numbered shell blocks, then a `# Notes:` list of known limitations written plainly.

`cli.py` is a `click` command group for operator tasks and for exercising business logic without starting the server. Options follow `--path --parser --export --outfile`, validated up front by a `validate_inputs()` that prints the valid options and exits. Progress uses `yaspin` spinners with `sp.ok("✔")`.

---

## 3. Data, ML and scientific Python

Structurally different from the backends, deliberately. Match the mode to the project's maturity.

### 3.1 The two modes

Pipeline mode: each stage is its own module, each module is a `click` CLI, and `utils.py` holds shared helpers.

```
code/
    main.py                  # controller
    preprocessing.py
    feature_engineering.py
    models.py
    train.py
    evaluate.py
    utils.py
```

Every file opens with an author banner comment, then a triple-quoted module docstring using single quotes, indented four spaces:

```python
# <author>
# <repo url>

'''
    Create, compile, train and save model
    Load dataset
'''
```

`click` options always carry `prompt=`, `default=` and `help=`, one option per stanza, closing paren on its own line:

```python
@click.command()
@click.option(
    "--resample_interval",
    prompt="Resample Interval: ",
    default=10,
    help="Resample dataset at every 'n'th minute"
)
def main(load_path, resample_interval, slice):
```

`main()` stitches stages together by rebinding the same name:

```python
df = load_dataset(load_path)
df = resample(df, resample_interval)
scaled = transform(df)
X, Y = convert_to_vectors(scaled, slice)
```

Shared helpers are imported module-qualified: `import utils`, then `utils.load_slices()`.

Research mode: top-to-bottom module-level execution, no `main()`, config as ALL-CAPS constants under the imports. Use it for one-off exploration, and move to pipeline mode the moment a script is run twice with different parameters.

### 3.2 Module docstrings that show the data

Paste the `df.head()` before and after into the module docstring, then explain the transformation and say where to change it. Reference your own functions by name in single quotes.

```python
'''
    This script pre-processes the dataset before model training.
    Takes the dataset from

       DOY  TIME  AP_IDX  F10.7  VALUE  YEAR
    0    9  0.01       6   69.2   7.88  2019
    1    9  0.02       6   69.2   7.98  2019

    and converts it into

       AP_IDX  F10.7  VALUE   day_sin  year_sin
    0       6   69.2   7.88 -0.999990 -0.947054

    'day_sin' encodes periodicity on the day scale. It is calculated in the
    'calc_day_sin' function.
'''
```

Function docstrings are absent in this kind of code. Instead put a one-line `#` comment above each block inside the function, four to eight per function, naming the step:

```python
# Calculate the metric at 8 bands
for i in range(8):
    inner_mask = create_mask(lat, lon, i)
    outer_mask = create_mask(lat, lon, i + 1)

    # Apply mask
    mask = outer_mask - inner_mask

    # Get band average
    avg = np.sum(values * mask) / np.sum(mask)
```

Note assumptions and coupling between functions in a comment:

```python
def calculate_year_sin(model_df: pd.DataFrame):
    # Assumes 'HOUR' and 'MINUTE' already calculated by 'calculate_day_sin'
```

### 3.3 Pandas and numpy

Prefer explicit loops that accumulate into a Python list and stack at the end. Legibility beats cleverness here.

```python
X = []
Y = []

for i in tqdm.tqdm(range(len(data) - INPUT_SLICE)):
    x = data[i:i + INPUT_SLICE]
    y = data[i + INPUT_SLICE][2]
    X.append(x)
    Y.append(y)

X = np.stack(X, axis=0)
Y = np.vstack(Y)
```

The dominant pandas pattern is `df.values.tolist()`, iterate rows as lists, build a list-of-lists, convert once at the end with an explicit `columns` list:

```python
rows = df.values.tolist()

lut = []
for row in tqdm.tqdm(rows):
    filename = row[6]
    timestamp = row[5]
    ...

output = pd.DataFrame(lut, columns=columns)
output.to_csv('output.csv', index=False)
```

No method chaining. No `.apply` in scripts. Vectorise only when the maths is genuinely elementwise, in one line assigned to a named intermediate. Hand-roll metrics from numpy rather than importing them.

Naming: `df`, `model_df`, `sub_df`, `data`, `output` for frames; `X` and `Y` capital for the dataset pair; `x_train, x_test, y_train, y_test` lowercase for splits.

Keras models are `Sequential()` with one `.add()` per layer, each spread across several lines with one argument per line, `Activation` as its own layer. Variable-depth networks take a `cells` argument normalised to a list, then add all but the last layer in a loop.

### 3.4 Progress and output

No `logging` in this code. `print()` and `tqdm`, and write `import tqdm` then `tqdm.tqdm(...)` — not `from tqdm import tqdm`.

Status lines take a `"... "` prefix and past tense, with bare `print()` calls for vertical space:

```python
print()
df = resample(df, resample_interval)
print(f"... Resampled at every {resample_interval}th minute")
print()
print_head(df)
```

```python
print(f"... Converted dataset into {len(X)} {slice}x{5} vectors")
print(f"X.shape : {X.shape}")
print(f"Y.shape : {Y.shape}")
```

Accumulate counters in the loop and report at the end: `print(f"... {skip} image(s) were skipped.")`. Print `df.head()` after each pipeline stage through a one-line `print_head` wrapper. Section separators are `print('*' * 50)`. Align colons in loose scripts:

```python
print("Number of unparsed files      : ", unparsed)
print("Number of unclassified files  : ", unclassified)
```

Handle `KeyboardInterrupt` explicitly in any loop long enough that losing work would hurt — save, report the counters, `sys.exit()`.

### 3.5 Typing in scientific code

Parameters only, never returns, vertically aligned when the names differ in length:

```python
def plot(
    plot_cols: list,          # List of columns to plot
    df       : pd.DataFrame,  # Dataframe
    save     : bool = False   # Path to save graph to
):
```

Same alignment in small dict literals:

```python
return {
    'mean': df.VALUE.mean(),
    'std' : df.VALUE.std(),
    'max' : max(df.VALUE),
    'min' : min(df.VALUE)
}
```

One parameter per line whenever there is more than one.

### 3.6 Plotting

Pyplot state machine, no `fig, ax` for simple plots. `plt.figure(figsize=(10, 6))`, plot calls, then title, ylabel, xlabel, legend in that order. Save before showing.

```python
plt.figure(figsize=(10, 6))
plt.plot(history.history['loss'])
plt.plot(history.history['val_loss'])
plt.title('Model Train vs Validation Loss')
plt.ylabel('Loss')
plt.xlabel('Epoch')
plt.legend(['Train loss', 'Validation loss'], loc='upper right')

if path:
    plt.savefig(os.path.join(path, 'train_vs_val_loss.png'))

plt.show()
```

Maps use cartopy with an explicit loop over categories and `cm.get_cmap('tab20', n)`.

### 3.7 Concurrency

Prefer process-level fan-out over in-process concurrency, driven by an `argparse --partition` flag, and say so in a comment:

```python
if __name__ == '__main__':
    # Set up for 8 threads, OS level
    parser = argparse.ArgumentParser(description='Index to process')
    parser.add_argument('--partition', type=int, help='partition number', required=True)
```

`argparse` appears only here; everywhere else use `click`. Time with `t0 = time.time()`.

### 3.8 Notebooks

No markdown cells — structure comes from a `#` comment at the top of each cell. Cells are one to eight lines, one action each, ending in a bare `df.head()` or `value_counts()` to render output. Imports are not hoisted; they appear in the cell where first used, under grouping comments (`# Import Models`, `# Import Metrics`). Alias seaborn as `sn`.

Define one evaluation helper early and call it once per model. The fitting cell is three lines: comment, construct and fit, evaluate.

```python
# Create and train a Random Forest classifier
rf = RandomForestClassifier(n_estimators=50)
rf.fit(x_train, y_train)
clfEvaluate(rf, x_test, y_test)
```

`random_state=42`. Variants are separate notebooks rather than a parameter (`5_sentence.ipynb`, `10_sentence.ipynb`, `full_text.ipynb`).

---

## 4. React and TypeScript

### 4.1 Formatting

```json
{
  "printWidth": 100,
  "semi": true,
  "singleQuote": false,
  "trailingComma": "all"
}
```

Double quotes and semicolons in all React code. ESLint is the stock flat config plus `eslint-plugin-prettier/recommended` last. Scripts are `"lint": "eslint ."` and `"format": "prettier --write ."`.

### 4.2 Components

Pages are `src/pages/PascalCase.tsx` with `export default function Items() {}` — a function declaration, default export. Shared components are named exports: `export function MainLayout({ children }: MainLayoutProps)`. Local sub-components sit in the same file as plain `function` declarations with inline prop annotations:

```tsx
function ItemFormDialog({
  item,
  onSave,
  trigger,
}: {
  item?: Item;
  onSave: (data: Partial<Item>) => void | Promise<void>;
  trigger: React.ReactNode;
}) {
```

Reused props get a named `interface XProps`. Small presentational helpers — `Stat`, `Kpi`, `Row`, `Section` — go at the bottom of the file that uses them.

With file-based routing, route files are kebab-case and the component is a non-exported function below the route:

```tsx
export const Route = createFileRoute("/items/")({
  head: () => ({ meta: [{ title: "Items" }] }),
  component: ItemsPage,
});

function ItemsPage() {
```

Non-route files are kebab-case (`app-shell.tsx`, `use-mobile.tsx`, `error-capture.ts`); class-like modules stay PascalCase (`FFTProcessor.ts`).

### 4.3 Data fetching

TanStack Query wrapped in a custom hook per resource, in `src/hooks/use-kebab-case.ts`, exported as `export function useItems()`. The hook returns a renamed object rather than the raw query:

```ts
return { items: rawData || [], isLoading, error, refetch };
```

`select` normalises the payload. Polling uses `useQueries` with `refetchInterval: 5000`.

`src/lib/api.ts` is a hand-written fetch layer: an `API_ENDPOINTS` object `as const`, `API_BASE_URL` from `import.meta.env.VITE_API_BASE_URL` with a localhost fallback, JSDoc on exported functions, and a fetch interceptor dispatching a window event on 401.

### 4.4 The async shape

Every async operation, in any frontend framework, has the same three parts:

```ts
try {
  setIsLoading(true);
  const data = await itemApi.getAll();
  setItems(data);
} catch (error) {
  console.error("Error loading items:", error);
  toast({ title: "Error", description: "Failed to load items", variant: "destructive" });
} finally {
  setIsLoading(false);
}
```

`console.error("<Verb>ing <thing>:", error)` followed by a destructive toast. Loading state is an `isLoading` boolean, paired with an `error` string where the UI needs it.

### 4.5 Styling

Tailwind inline in JSX, `@/` alias for everything under `src`, relative paths only for siblings. shadcn is vendored into `components/ui/` but mostly bypassed — write raw elements with Tailwind. Conditional classes are template literals rather than `cn()`:

```tsx
className={`inline-flex items-center gap-2 ${s.badge}`}
```

On Tailwind v4, define semantic tokens beyond shadcn's defaults — `bg-surface`, `bg-surface-2`, `border-border`, `text-muted-foreground` — and order class strings canonically: position, display, box, spacing, typography, colour, state.

```tsx
className="group rounded-2xl border border-border bg-surface p-4 transition hover:border-primary/40"
```

Typography habits: middot separators in breadcrumb-style labels, uppercase eyebrow labels with `tracking-[0.25em]`, and the `…` character in placeholders.

### 4.6 TypeScript

`interface` for object shapes, `type` for unions and aliases. Types live next to the code that consumes them; a `types/` folder holds only ambient `.d.ts`. Generics where the component is genuinely generic (`DataTableProps<T>`).

Context follows one shape: `createContext` with a default object, then `export function XProvider({ children }: { children: ReactNode })`, then `export const useX = () => useContext(XContext)`.

Seed and mock data are typed module constants in `src/lib/`, with a lookup object keyed by union member for per-status styling:

```ts
export type Machine = { id: string; name: string; status: MachineStatus };
export const machines: Machine[] = [...];
```

### 4.7 Naming

Handlers are `handleX`. Loaders are `loadX`, fetchers `fetchX` or `getX`. Booleans are `isX` or `showX`. Constants are SCREAMING_SNAKE. Lookup maps are PascalCase (`VehicleTypes`).

---

## 5. Vue 3 and Electron

Vue 3 with `<script setup lang="ts">`, Pinia, vue-router and shadcn-vue. Single quotes and no semicolons in `.vue`, stores and composables; semicolons in `src/api/` and all of `electron/`.

Script block first, then template, then `<style scoped>`. Props are a named `interface` above `defineProps<T>()` or `withDefaults`. Emits use the call-signature tuple form. A barrel `index.ts` per folder re-exports defaults as named.

Pinia stores are setup-style with `// State`, `// Getters`, `// Actions` banner comments repeated in the return object, and `persist: { storage: sessionStorage }`. Composables live in `src/composables/` as `export function useX()`.

Router uses `createWebHashHistory()`, all routes in one array, every component lazily imported, `meta: { requiresAuth, requiresAdmin, layout, guard }`, catch-all `'/:catchAll(.*)'`. Declare guards in exactly one place.

Electron IPC channels are `'domain:verb'` with camelCase verbs (`'user:getAll'`, `'config:writeSettings'`). Handlers register from `export function registerXHandlers()` called in `main.ts`. Pick one result convention — raw value or `{ success, data, error }` envelope — and hold it across every channel. Renderer API modules are object literals of arrow functions with a typed return and a one-line comment per method. `webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }`.

---

## 6. Do not write these

These patterns exist in the codebase this guide describes. Do not reproduce them.

Bare `except:` or `except Exception:` with `pass` or `continue`. Catch the specific exception, or catch broadly and log what failed along with the identifier of the item that failed.

`foo`, `bar`, `blah` and `temp` as names for load-bearing values. Use the domain noun.

`print()` inside route handlers and services when the project has a configured logger. `print()` stays in scripts, notebooks and CLIs.

`db.commit()` inside a loop body. Commit once per request unless the operation genuinely needs incremental durability.

Dead code, commented-out blocks, unused imports and scaffolding left in place. Delete it.

Typos in identifiers and user-visible strings.

Crash-as-control-flow — `x = 0/0` to force an except branch, or `raise Exception()` inside a try purely to jump. Use an explicit branch.

Module-level side effects at import: a generator called and discarded, `create_all()` in a try/except at module scope, a session singleton imported across modules. Put startup work in `lifespan`.

Masking validation errors behind a generic message. A `RequestValidationError` handler returning "sorry for the inconvenience" makes the API undebuggable.

Shipping without tests. Write pytest tests for anything with branching logic, in `tests/` mirroring the package layout.

Hardcoded absolute paths and edited-in-place resume offsets (`urls[509:]`). Take them as `click` options with defaults.

---

## 7. Quick reference

| Decision | Answer |
|---|---|
| Python API framework | FastAPI, `async def` handlers throughout |
| Project layout | Flat `routes/ utils/ database/` unless async + Alembic, then layered `core/ routers/api/v1/ schema/` |
| Config | `dotenv.dotenv_values` into ALL_CAPS module constants in `const.py`, no defaults |
| ORM | SQLAlchemy classic `Column(...)`; `Mapped[]` only in the async layered layout |
| Migrations | None in flat layout (`create_all` via CLI); Alembic in layered |
| Auth | PyJWT HS256, HttpOnly cookie named `Authorization`, integer roles via `ROLE_MAPPING` |
| Authorisation | `check_role(token, ['admin'])` as the first statement of the handler body |
| Response shape | Bare dict or list, no envelope, no `response_model=` |
| Errors | Guard clauses raising `HTTPException`; try/except only around foreign I/O |
| Timestamps | `created_ts` / `edited_ts`, `datetime.utcnow` default, local tz for display |
| Free-form data | `meta = Column(JSON)` with the shape in a triple-quoted string below it |
| Docstrings | Google style with `Permitted Roles:` on routes; none on utils; long data-shaped module docstrings in ML code |
| String formatting | f-strings, always |
| Script CLI | `click` with `prompt` + `default` + `help`; `argparse` only for OS-level partitioning |
| Progress | `import tqdm` then `tqdm.tqdm(...)`; `print(f"... Done")` status lines |
| Frontend quotes | Double + semicolons in React; single + no semicolons in `.vue` |
| Frontend data | TanStack Query in a `useX()` hook returning a renamed object |
| Async UI | `try / catch console.error + destructive toast / finally setIsLoading(false)` |
| Path alias | `@/` for everything under `src`, relative only for siblings |
| Health route | Present in every service, short literal payload |
