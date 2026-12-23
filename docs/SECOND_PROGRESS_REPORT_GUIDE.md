# HKBU COMP FYP (ISA) — Second Progress Report Blueprint & Technical Design Pack

> **Project Title:** An AI-assisted Online System for X-Ray Report Generation (`RadAssist AI`)  
> **Student:** PANG Ho Yiu (`23226609`)  
> **Concentration:** BSc (Hons) in Computer Science — Information Systems and Analytics (ISA)  
> **Submission Deadline (Handbook p. 7):** **January 4, 2027 (5:00 pm)** via Turnitin + Supervisor submission  
> **Mid-Point Presentation & Live Demo (Handbook p. 7):** **January 6–8, 2027** (30% of FYP grade; Supervisor 66% / Observer 34%)

---

> [!TIP]
> **Ready-to-Edit Word Template & Rendered UML/ER PNGs Available!**  
> - **Word `.docx` Template (with 9 rendered UML/ER diagrams & 15 live screenshots embedded):** `docs/23226609_Second_Progress_Report_Template.docx`  
> - **High-DPI UML & ER PNGs:** `docs/report-diagrams/` (`01_use_case_diagram.png` .. `09_sequence_review_endorse_portal.png`)

> [!CAUTION]
> **HKBU Academic Integrity & Section 11 Generative AI Compliance Notice (FYP Handbook pp. 27–29)**
>
> 1. **Do NOT copy-paste LLM prose into your Turnitin report.** The HKBU CS FYP Handbook (Section 11, p. 28) explicitly states: *"Reports that include text generated from a large-scale language model (LLM) are prohibited. LLMs are allowed to be used for editing (grammar checking, polishing, formatting) text solely written by the authors."* Turnitin scans all submissions for **both plagiarism and Gen AI writing**.
> 2. **How to use this document safely:** This pack provides your **ISA Section 5.2.4 structural checklist**, verified **system specifications**, **Mermaid UML/ER diagrams** (which you can render to PNG/SVG and explain in your own words), **real-world cost estimation models**, **CURV NeurIPS 2025 literature facts**, and **ACM references**. Draft all narrative paragraphs in **your own voice**.
> 3. **Mandatory Disclosure:** All AI assistance used during development, figure creation, or grammar polishing **must be disclosed** in the **Acknowledgments** section (see Template in Part E). Failure to disclose Generative AI usage is treated as plagiarism under HKBU regulations.

---

## Report Structure Checklist (ISA Section 5.2.4, Handbook p. 14)

Use the chapter map below so nothing expected by the Supervisor or Observer is missed:

1. **Title Page, Abstract & Table of Contents** (brief project scope update since 1st Progress Report)
2. **Revision / Progress Summary Since 1st Progress Report** *(incorporating 28 Oct 2026 supervisor feedback)*
3. **Chapter 1 — System Analysis (ISA 5.2.4a)**
   - 1.1 Use Case Model (Use Case Diagram + Use Case Descriptions)
   - 1.2 Analysis Class Diagram *(attributes only)*
   - 1.3 Activity Diagrams (Workflows) with Descriptions
   - 1.4 User Interface Prototype & Screen Mapping *(screenshots in `docs/screenshots/`)*
4. **Chapter 2 — System Design (ISA 5.2.4b)**
   - 2.1 Design Class Diagram & Descriptions *(attributes + methods)*
   - 2.2 Sequence Diagrams with Descriptions
   - 2.3 State Charts with Descriptions *(Case lifecycle + async AI sub-states)*
   - 2.4 Database Design & Physical Data Model *(8 MongoDB/Cosmos DB collections + GridFS)*
5. **Chapter 3 — Real-World Deployment & Cost Estimation Addendum** *(addressing 1st Progress Report feedback: On-Premise Hospital vs. Cloud vs. Hybrid)*
6. **Chapter 4 — Core VLM Literature Grounding (`CURV`, NeurIPS 2025) & Semester 2 Plan** *(including ISA 5.2.5 Test Plan preview & updated schedule)*
7. **References (ACM Style) & Acknowledgments (Section 11 AI Disclosure)**

---

## Part A: System Analysis (ISA Section 5.2.4a)

### A.1 Use Case Model

#### Actors (5 RBAC Roles in `backend/utils/roles.js`)
1. **Referring Doctor (`doctor`):** Manages inpatient/outpatient EHR charts, monitors 12-hour Sepsis trends, books Chest X-Ray examinations (with 7-day duplicate check), tracks follow-ups, and reads finalized reports.
2. **Radiographer / Technician (`technician`):** Views Requested Queue, verifies 5-point patient arrival safety checklist, uploads DICOM Part 10 / JPEG / PNG films, and triggers automated CURV drafting. *(Strict boundary: Patient Chart is read-only.)*
3. **Radiologist (`radiologist`):** Reviews AI-drafted sentence tags, switches Normal/Abnormal classifications, draws calibrated DICOM lesion/CTR measurements, inspects Blind Second Reader & LangGraph Agent panels, edits & endorses reports, exports Simple/Complicated PDF/DOCX, and manages public share tokens.
4. **System Administrator (`admin`):** Manages user accounts and roles (`POST/PUT /api/users`), inspects immutable audit logs (`AuditLog`), performs bulk maintenance, and holds super-role clinical access.
5. **Patient (`patient`):** Authenticated portal user scoped strictly to their own `patientId` (`patientReadsOwnOnly`), viewing endorsed reports, bilingual plain-language summaries (`Patient Summary` / `報告重點摘要`), sentence-queued TTS read-aloud, and clickable Pre-X-Ray preparation guides.

#### Use Case Diagram (Mermaid)

```mermaid
flowchart LR
    DOC(["Referring Doctor"])
    TECH(["Technician"])
    RAD(["Radiologist"])
    ADM(["Admin"])
    PAT(["Patient"])
    CURV(["Local CURV-3B (MLX)"])
    AZ(["Azure OpenAI + LangGraph"])

    subgraph RadAssist_System["RadAssist AI Information System"]
        UC01["UC-01: Manage Patient EHR & Sepsis Monitor"]
        UC02["UC-02: Book Chest X-Ray (7-Day Dup Guard)"]
        UC03["UC-03: Confirm Arrival Safety & Upload DICOM"]
        UC04["UC-04: Auto-Generate CURV Draft & Azure Boxes"]
        UC05["UC-05: Review Sentence Tags & Calibrate CTR"]
        UC06["UC-06: Inspect Blind Second Reader & Agent"]
        UC07["UC-07: Endorse Report & Escalate Critical Cases"]
        UC08["UC-08: Export Simple / Complicated PDF & DOCX"]
        UC09["UC-09: View Bilingual Portal, TTS & X-Ray Prep"]
        UC10["UC-10: Manage RBAC Users & Audit Logs"]
    end

    DOC --> UC01
    DOC --> UC02
    DOC --> UC08
    TECH --> UC03
    RAD --> UC05
    RAD --> UC06
    RAD --> UC07
    RAD --> UC08
    ADM --> UC10
    ADM --> UC05
    PAT --> UC09

    UC03 -.->|"triggers async"| UC04
    UC04 --> CURV
    UC04 --> AZ
    UC06 --> AZ
    UC07 -.->|"post-endorse lay summary"| AZ
```

#### Core Use Case Specification Table (Write detailed Normal/Alternative Flows in your own words)

| UC ID | Use Case Name | Primary Actor(s) | Key Preconditions | Postconditions / DB Effects |
| :--- | :--- | :--- | :--- | :--- |
| **UC-01** | Manage Patient Chart & Sepsis Monitor | Doctor | Authenticated as `doctor` / `radiologist` / `admin` | Updates `Patient` (`observations[]`, `labOrders[]`, `medOrders[]`, `careNotes[]`); flags urgent sepsis if worsening trajectory detected |
| **UC-02** | Request Chest X-Ray | Doctor | Patient exists; booking slot checked (`GET /api/cases/availability`) | Checks 7-day duplicate X-ray warning; creates `Case` with `status: 'requested'`; auto-fills EHR context if blank |
| **UC-03** | Confirm Arrival & Upload DICOM | Technician | `Case.status === 'requested'`; 5 arrival checkboxes ticked | Single-pass DICOM parse (`pixelSpacingMm`, SID/SOD, `view`); stores image in GridFS; `status` → `'pending'`, starts CURV async |
| **UC-04** | Async Draft & Vision Localization | System / CURV / Azure | Film stored in GridFS | `CURV-mlx` outputs `<findings>`, `<thinking>`, `<impression>` → `findingTags[]`; `status` → `'pending_approve'`; Azure places 1-to-1 boxes + starts Blind Second Reader |
| **UC-05** | Sentence-Tag Review & Calibrated CTR | Radiologist | `Case.status === 'pending_approve'` | Inline edits, drag reorder, `POST /api/cases/:id/classify-tags`, `boxDeclined` guard, Erect PA-only `0.50` CTR check, appends `editLog[]` |
| **UC-06** | Blind Second Reader & Evidence Agent | Radiologist | Case has film + patient record | `secondOpinion` evaluates image+EHR (zero CURV leakage); `agent` runs `search_similar_cases`, `search_guideline`, `notify` (saved idempotently) |
| **UC-07** | Endorse & Clinical Escalation | Radiologist | Draft reviewed | Sets `status: 'completed'`, stamps `finalizedBy`/`finalizedAt`, locks report, extracts `followUp`, triggers `critical` escalation + bilingual `laySummary` |
| **UC-08** | Export Report (Simple / Complicated) | Radiologist, Doctor | Radiologist (draft/endorsed); Doctor (endorsed only) | Generates 1-page A4 Simple or Annotated Complicated `.pdf` / `.docx` (excludes `<thinking>`) |
| **UC-09** | Patient Portal & Pre-X-Ray Prep | Patient | Authenticated as `patient` linked to `patientId` | Shows clickable upcoming appointments & checklists; shows endorsed reports + EN/TC `Patient Summary` + TTS only |
| **UC-10** | User Administration & Audit Trail | Admin | Authenticated as `admin` | CRUD on `User`, inspects `AuditLog` (`action`, `userId`, `affectedCaseId`, `oldValue`, `newValue`) |

---

### A.2 Analysis Class Diagram (*Attributes Only — per ISA Section 5.2.4a*)

> **ISA Rule Reminder:** In System Analysis, show **domain entities and attributes only** (no implementation methods yet).

```mermaid
classDiagram
    class User {
        +String userId
        +String username
        +String name
        +String email
        +String role
        +String department
        +String patientId
        +Boolean isActive
        +Date lastDigestAt
    }

    class Patient {
        +String patientId
        +String name
        +String age
        +String sex
        +String history
        +String medicines
        +String ward
        +String bed
        +String admissionStatus
        +Array observations
        +Array labResults
        +Array medOrders
        +Array careNotes
    }

    class Case {
        +String caseId
        +String patientId
        +String status
        +Boolean urgent
        +String view
        +String diagnosis
        +String reportText
        +String comment
        +String remarks
        +Array findingTags
        +Array measurements
        +String analysisState
        +String boxesState
        +String secondOpinionState
        +String laySummaryState
        +Object fusionResult
        +Object agentResult
        +Object laySummary
        +Object followUp
        +Array pixelSpacingMm
        +Number estimatedMagnification
        +String shareToken
        +Date finalizedAt
    }

    class Finding {
        +String label
        +Number confidence
        +Number[] bbox
        +String location
        +String size
        +String sentence
        +String status
        +String source
        +String severity
        +String bboxSource
        +String tagKey
    }

    class Notification {
        +String userId
        +String role
        +String eventType
        +String caseId
        +String title
        +String message
        +Boolean urgent
        +Boolean read
        +Date digestSentAt
    }

    class AuditLog {
        +String logId
        +Date timestamp
        +String userId
        +String action
        +String details
        +String affectedCaseId
        +String oldValue
        +String newValue
    }

    Patient "1" --> "0..*" Case : owns_studies
    User "0..1" --> "0..1" Patient : portal_account
    Case "1" *-- "0..*" Finding : localized_regions
    User "1" --> "0..*" Notification : receives
    User "1" --> "0..*" AuditLog : triggers
```

---

### A.3 Activity Diagrams (ISA Section 5.2.4a)

#### Diagram 1: End-to-End 5-Role Clinical Imaging Workflow

```mermaid
flowchart TD
    Start([Start: Referring Doctor Reviews Patient]) --> DupCheck{"Prior CXR within 7 days?"}
    DupCheck -->|Yes| ConfirmDup["Show Duplicate Warning Prompt"]
    DupCheck -->|No| Book["Create Booking (status: requested)"]
    ConfirmDup -->|Proceed| Book
    Book --> TechArrival["Technician Confirms 5-Point Arrival Checklist"]
    TechArrival --> Upload["Upload DICOM / JPEG / PNG"]
    Upload --> ParseDICOM["Single-Pass DICOM Parser + GridFS Store (status: pending)"]
    ParseDICOM --> ForkAI{"Async Background AI Pipeline"}
    ForkAI --> CURV["Local CURV-3B Inference (FINDINGS + COMMENT + hidden thinking)"]
    CURV --> SplitTags["Assemble findingTags[] (status: pending_approve)"]
    SplitTags --> ForkPost{"Parallel Post-Draft Tasks"}
    ForkPost --> Boxes["Azure Vision Bounding Boxes (1-to-1 tagKey)"]
    ForkPost --> SecondReader["Blind Second Reader (Film + EHR + Sepsis ONLY)"]
    Boxes --> RadReview["Radiologist Review: Edit Tags, Calibrate CTR, Run LangGraph Agent"]
    SecondReader --> RadReview
    RadReview --> Endorse["Endorse & Sign Report (status: completed)"]
    Endorse --> PostEndorse{"Post-Endorsement Automation"}
    PostEndorse --> CriticalCheck["Critical Pattern Check -> Urgent Notify"]
    PostEndorse --> FollowUpExt["Extract Follow-Up Timeline"]
    PostEndorse --> LaySum["Generate EN/TC Lay Summary for Patient Portal"]
    CriticalCheck --> Done([End: Doctor & Patient Portal Updated])
    FollowUpExt --> Done
    LaySum --> Done
```

#### Diagram 2: Calibrated DICOM Measurement & Erect PA CTR Guard

```mermaid
flowchart TD
    MStart([Radiologist Activates Measure / CTR Tool]) --> Draw["Draw Line or Heart/Thorax Diameters on Canvas"]
    Draw --> HasPS{"Has PixelSpacing (0028,0030)?"}
    HasPS -->|Yes| CalcBodyDirect["Body mm = lengthPx * PixelSpacing"]
    HasPS -->|No| HasIPS{"Has ImagerPixelSpacing (0018,1164)?"}
    HasIPS -->|Yes| CheckMag{"Has ERMF or SID/SOD?"}
    CheckMag -->|Yes| CalcBodyMag["Body mm = (lengthPx * ImagerPS) / Magnification"]
    CheckMag -->|No| FilmOnly["Report Film Shadow mm only"]
    HasIPS -->|No| PxOnly["Report Pixels (px) only"]
    CalcBodyDirect --> IsCTR{"Tool == CTR Heart Size?"}
    CalcBodyMag --> IsCTR
    FilmOnly --> IsCTR
    IsCTR -->|No| AddLesionTag["Format Lesion Tag (mm/cm) & Save measurement"]
    IsCTR -->|Yes| ViewCheck{"Case View == Erect 'PA'?"}
    ViewCheck -->|Yes| EvalCutoff["Compute CTR; Flag Cardiomegaly if CTR > 0.50"]
    ViewCheck -->|No AP / Supine / Lateral| SuppressCutoff["Record CTR value; Suppress >0.50 Cardiomegaly Flag"]
    EvalCutoff --> SyncTag["Upsert kind:'ctr' Tag in findingTags[]"]
    SuppressCutoff --> SyncTag
```

---

### A.4 User Interface Prototype Mapping (ISA Section 5.2.4a)

All UI prototypes have progressed from the 1st Progress Report wireframes to an active Vanilla JS SPA (Vite 8 + Tailwind CSS 3) implementation. Reference the actual captured screenshots stored in `docs/screenshots/`:

| Screen / Module | Primary Role(s) | Screenshot Reference |
| :--- | :--- | :--- |
| Role-Based Login & Registration | All 5 Roles | `docs/screenshots/01-login.png` |
| Radiologist / Clinical X-Ray Worklist | Radiologist, Doctor, Admin | `docs/screenshots/02-worklist.png` |
| Patient Master Index & Clinical Chart | Doctor, Radiologist, Tech (RO) | `docs/screenshots/03-patient-master.png`, `04-patient-chart.png` |
| Chest X-Ray Booking Calendar (7-day check) | Doctor | `docs/screenshots/05-xray-booking.png` |
| 12-Hour Sepsis Monitor Storyboard | Doctor, Radiologist | `docs/screenshots/06-sepsis-monitor.png` |
| Technician Arrival & Film Upload | Technician | `docs/screenshots/09-tech-requests.png`, `10-upload-xray.png` |
| Review Workspace (Tags, Tools, CTR, 2nd Reader, Agent) | Radiologist | `docs/screenshots/review-a-header-actions.png` .. `review-f-second-reader-agent.png` |
| Notifications, Admin Users & Audit Log | Staff / Admin | `docs/screenshots/14-notifications.png`, `15-admin-users.png`, `16-admin-audit.png` |
| Bilingual Patient Portal (EN/繁中 + Pre-X-Ray Prep) | Patient | `docs/screenshots/17-patient-report-en.png`, `18-patient-xray-zh.png`, `19-patient-appointments-zh.png` |

---

## Part B: System Design (ISA Section 5.2.4b)

### B.1 Design Class Diagram (*Attributes & Methods — per ISA Section 5.2.4b*)

```mermaid
classDiagram
    class CaseController {
        +listCases(req, res)
        +requestExam(req, res)
        +confirmArrival(req, res)
        +createCase(req, res)
        +getCase(req, res)
        +updateCase(req, res)
        +analyzeCase(req, res)
        +classifyTags(req, res)
        +secondOpinionCase(req, res)
        +agentCase(req, res)
        +finalizeCase(req, res)
        +laySummaryCase(req, res)
        +updateFollowUp(req, res)
        +handoverSummary(req, res)
        +runSlaCheck(req, res)
    }

    class CurvBridgeService {
        -String curvBaseUrl
        -Number timeoutMs
        +inferDraft(imageBuffer, clinicalContext) Object
        +stripThinkingForClient(text) String
        +splitSentencesToTags(findingsText) Array
    }

    class AzureAiService {
        -String endpoint
        -String deployment
        +classifyFindingTags(sentences) Array
        +placeFilmBoxes(imageB64, abnormalTags) Array
        +runBlindSecondOpinion(imageB64, patientEhr, sepsisData) Object
        +generateChartFindings(endorsedReport) Array
        +generateBilingualLaySummary(endorsedReport) Object
        +summarizeDiagnosis(endorsedReport) String
    }

    class LangGraphAgentService {
        +runClinicalAgent(caseDoc, patientDoc) Object
        +searchSimilarCases(queryText, topK) Array
        +searchGuideline(queryTerms) Object
        +notifyClinicianEmail(recipient, subject, body) Boolean
    }

    class DicomParserUtil {
        +parseSinglePass(buffer) DicomMetadata
        +extractPixelSpacing(tags) Array
        +computeMagnification(tags) Object
        +renderNormalizedPng(pixelData, metadata) Buffer
    }

    class ClinicalAutomationUtil {
        +detectCriticalFindings(tags) Object
        +extractFollowUp(comment, reportText) Object
        +buildClinicalContextFromPatient(patient) String
    }

    CaseController --> CurvBridgeService : drafts report
    CaseController --> AzureAiService : tags boxes secondReader laySummary
    CaseController --> LangGraphAgentService : clinical evidence
    CaseController --> DicomParserUtil : parses upload
    CaseController --> ClinicalAutomationUtil : escalation & EHR context
```

---

### B.2 Sequence Diagrams (ISA Section 5.2.4b)

#### Sequence 1: Film Upload & Asynchronous Dual-AI Pipeline

```mermaid
sequenceDiagram
    actor Tech as Radiographer
    participant UI as Vanilla JS SPA UI
    participant API as Express CaseController
    participant DICOM as DicomParserUtil
    participant DB as MongoDB / GridFS
    participant CURV as FastAPI + CURV-3B (MLX)
    participant AZ as Azure OpenAI

    Tech->>UI: Upload .dcm file + confirm 5 arrival checks
    UI->>API: POST /api/cases (multipart JWT)
    API->>DICOM: parseSinglePass(buffer)
    DICOM-->>API: pixelSpacingMm, SID/SOD, ViewPosition, window PNG
    API->>DB: Store film in GridFS + save Case (status='pending', analysisState='running')
    API-->>UI: 201 Created (Immediate return; non-blocking UI)

    par Background CURV Generation
        API->>CURV: POST :8001/analyze (resized film + indication)
        CURV-->>API: <findings>, <thinking>, <impression>
        API->>DB: Save findingTags[], comment, reportText; status='pending_approve', analysisState='done'
        API->>DB: Trigger Notify(eventType='draft_ready')
    end

    par Post-Draft Localization & Blind Second Reader
        API->>AZ: classifyFindingTags + placeFilmBoxes(image, abnormalTags without boxDeclined)
        AZ-->>API: bboxes [l,t,w,h] + bboxSource='vision'|'zone'
        API->>AZ: runBlindSecondOpinion(image, Patient EHR, Sepsis 12h) [NO CURV DRAFT]
        AZ-->>API: fusionResult {summary, diagnosis, differentials, suggested_next_step}
        API->>DB: Update findings[], boxesState='done', secondOpinionState='done'
    end
```

#### Sequence 2: Radiologist Review, Endorsement & Post-Endorsement Automation

```mermaid
sequenceDiagram
    actor Rad as Radiologist
    participant UI as Review Workspace
    participant API as Express CaseController
    participant Auto as ClinicalAutomationUtil
    participant AZ as Azure OpenAI
    participant DB as MongoDB

    Rad->>UI: Edit/reorder tags, draw calibrated lesion/CTR, inspect Second Reader & Agent
    UI->>API: PUT /api/cases/:id (tags, measurements, status unchanged)
    API->>AZ: classifyTags / placeBoxes only for new abnormal tags (!boxDeclined)
    API->>DB: Append diff to case.editLog[], save draft

    Rad->>UI: Click "Endorse Report"
    UI->>API: POST /api/cases/:id/finalize
    API->>DB: Set status='completed', finalizedBy, finalizedAt
    API->>Auto: detectCriticalFindings(abnormal findingTags)
    alt Critical Pattern Found (e.g. Pneumothorax / Sepsis)
        Auto-->>API: urgent=true, reasons[]
        API->>DB: Set urgent=true, insert Urgent Notifications for Doctor/Admin
    end
    API->>Auto: extractFollowUp(comment, reportText)
    API->>DB: Save followUp {recommended, timeframe, modality, status:'pending'}
    par Background Endorsed-Only Patient Outputs
        API->>AZ: generateChartFindings(cleanEndorsedText)
        API->>AZ: generateBilingualLaySummary(cleanEndorsedText)
        AZ-->>API: EN + TC 4-part summary + disclaimer
        API->>DB: Save laySummary, chartFindings, Notify(patient + doctor)
    end
```

---

### B.3 State Charts (ISA Section 5.2.4b)

#### Case Lifecycle State Chart (`Case.status`)

```mermaid
stateDiagram-v2
    [*] --> requested : Doctor books X-Ray (POST /api/cases/request)
    requested --> requested : Technician confirms Arrival Checklist (/arrive)
    requested --> pending : Technician uploads Film/DICOM (POST /api/cases)
    [*] --> pending : Direct Film Upload without prior booking
    pending --> pending_approve : CURV draft saved (analysisState='done')
    pending --> completed : Radiologist writes manual draft & Endorses
    pending_approve --> pending_approve : Radiologist edits tags, runs Re-run AI, measures CTR
    pending_approve --> completed : Radiologist clicks Endorse Report (/finalize)
    completed --> finalized : Legacy normalized / imported finalized MIMIC record
    completed --> [*] : Archived & Read-Only for Doctor / Patient
```

#### Parallel Async Sub-State Machines on `Case`

| State Field | States (`enum`) | Purpose |
| :--- | :--- | :--- |
| `analysisState` | `none` → `running` → `done` | Tracks background `CURV-mlx` draft generation |
| `boxesState` | `''` → `running` → `done` / `failed` | Tracks 1-to-1 Azure OpenAI bounding box placement |
| `secondOpinionState` | `''` → `running` → `done` / `failed` / `unavailable` | Tracks blind Image+EHR Second Reader check |
| `chartFindingsState` | `''` → `running` → `done` / `failed` / `unavailable` | Tracks post-endorsement structured chart finding extraction |
| `laySummaryState` | `''` → `running` → `done` / `failed` / `unavailable` | Tracks post-endorsement EN/TC Patient Summary (`laySummaryFor` hash prevents duplicate regeneration) |

---

### B.4 Database Design & Physical Data Model (ISA Section 5.2.4b)

RadAssist AI uses **MongoDB / Azure Cosmos DB (MongoDB API)** with **8 Mongoose Collections + GridFS Binary Storage**.

#### Entity-Relationship Diagram (Mermaid)

```mermaid
erDiagram
    PATIENT ||--o{ CASE : "has_studies (patientId)"
    USER ||--o| PATIENT : "patient_portal_link (patientId)"
    USER ||--o{ NOTIFICATION : "receives (userId)"
    USER ||--o{ AUDITLOG : "acts (userId)"
    CASE ||--o| CASEEMBEDDING : "indexed_as (caseId)"
    CASE ||--o{ FINDING_EMBEDDED : "contains"
    CASE ||--o{ MEASUREMENT_EMBEDDED : "contains"
    CASE ||--o| GRIDFS_FILES : "film_binary (imageId)"

    PATIENT {
        string patientId PK
        string name
        string age
        string sex
        string admissionStatus
        mixed observations
        mixed labResults
        mixed medOrders
    }
    CASE {
        string caseId PK
        string patientId FK
        string status
        boolean urgent
        string view
        string shareToken UK
        objectId imageId FK
        date finalizedAt
    }
    USER {
        string userId PK
        string username UK
        string email UK
        string role
        string patientId FK
        boolean isActive
    }
    CASEEMBEDDING {
        string caseId FK
        string model
        string textHash
        number[] vector
    }
    NOTIFICATION {
        string userId FK
        string eventType
        string caseId FK
        boolean urgent
        boolean read
    }
    AUDITLOG {
        string logId PK
        string userId FK
        string action
        string affectedCaseId
        date timestamp
    }
```

#### Physical Data Model Summary (All 8 Collections + GridFS)

| Collection | Primary / Unique Keys | Cosmos DB Required Indexes | Key Stored Structures |
| :--- | :--- | :--- | :--- |
| **`cases`** | `caseId` (unique), `shareToken` (sparse unique) | `patientId`, `status`, `createdBy`, `createdAt`, `scheduledAt`, `imageId`, `urgent` | Embedded `findingTags[]`, `findings[]`, `measurements[]`, `editLog[]`, `arrival{}`, `followUp{}`, `sourceReport{}`, `fusionResult{}`, `agentResult{}`, `laySummary{}`, DICOM geometry (`pixelSpacingMm`, `estimatedMagnification`, `distanceSourceToDetectorMm`, `distanceSourceToPatientMm`) |
| **`patients`** | `patientId` (unique) | `updatedAt` | Demographics, `ward`, `bed`, `admissionStatus`, `observations[]`, `labOrders[]`, `labResults[]`, `medOrders[]`, `careNotes[]` |
| **`users`** | `userId` (unique), `username` (unique), `email` (unique) | `role`, `isActive`, `patientId` | `password` (bcrypt hash), `role` (`technician\|radiologist\|doctor\|admin\|patient`), `lastDigestAt` |
| **`notifications`** | `_id` | `(userId, createdAt desc)`, `(userId, read)`, `(userId, digestSentAt, createdAt)`, `(userId, eventType, caseId)` | `eventType` (`case_registered\|draft_ready\|endorsed\|urgent\|lay_summary\|sla_reminder`), `digestSentAt` |
| **`auditlogs`** | `logId` (unique) | `timestamp`, `action`, `userId` | Immutable trace: `oldValue`, `newValue`, `affectedCaseId`, `details` |
| **`caseembeddings`** | `(caseId, model)` compound unique | `(caseId, model)` | `textHash`, `vector[]` (cosine retrieval cache for LangGraph `search_similar_cases`) |
| **`agentsettings`** | `key` (unique) | `key` | Runtime agent settings (e.g., `notifyReadyAt` threshold timestamp) |
| **`counters`** | `_id` (sequence name) | `_id` | Atomic sequence generator for deterministic IDs (`PT-2026-xxxx`, `CASE-*`) |
| **`images.files` & `images.chunks`** | `_id` (`ObjectId`) | GridFS default `(files_id, n)` | Full-resolution uploaded chest radiographs & DICOM rendered PNGs |

---

## Part C: Real-World Deployment & Cost Estimation Addendum

> **Directly addresses Supervisor feedback from 1st Progress Report:** Compare real-world hospital on-premise deployment vs. cloud-based SaaS vs. Hybrid deployment.

### Baseline Workload Assumptions
- **Setting:** Medium-sized Hong Kong hospital / imaging centre (**3,000 Chest X-Rays / month** = **36,000 studies / year**; ~100/day, peak bursts during morning rounds).
- **Planning Horizon:** **36 Months (3 Years)**; Exchange Rate: **1 USD = 7.80 HKD**.
- **AI Workload Profile per Study:**
  1. **CURV-3B VLM inference:** 1 image (~224–512px normalized) → ~350 output tokens (`<findings>`, `<thinking>`, `<impression>`).
  2. **Azure OpenAI auxiliary steps:** Sentence-tag classification + Film box placement + Blind Second Reader + Endorsed Chart Findings + Bilingual Lay Summary + Optional LangGraph Agent (~4,500 input + ~1,500 output tokens total per study on average).
- **Storage Profile:** ~2 MB compressed/processed GridFS film + ~15 KB JSON metadata/study ≈ **~75 GB/year** active imaging DB growth (~225 GB over 3 years + redundant backup ≈ 1 TB).

### 3-Option Deployment Comparison Matrix

| Cost Component | Option A: Pure On-Premise Hospital | Option B: Pure Cloud SaaS (Azure East Asia / HK) | Option C: Recommended Hybrid Architecture |
| :--- | :--- | :--- | :--- |
| **VLM Compute (`CURV-3B`)** | 1× Mac Studio M2/M3 Ultra (96 GB Unified) OR 1× Dell PowerEdge + NVIDIA L40S 48 GB on hospital LAN | 24×7 Dedicated GPU VM (`Azure NC4as_T4_v3` 16 GB T4 right-sized: `$420/mo`; or `NC24ads_A100_v4` enterprise batching: `$1,750/mo`) | **On-Premise Compact Node:** Mac Studio M2/M3 Ultra (64–96 GB) running `CURV-3B (MLX)` behind hospital firewall |
| **App & DB Hosting** | On-prem Linux VM (Node/Express) + local MongoDB Enterprise / 2 TB NAS RAID | Azure App Service (`P1v3` `$130/mo`) + Azure Cosmos DB (`$180/mo`) + Blob/GridFS & monitoring (`$130/mo`) | Azure App Service + Cosmos DB + monitoring (`$290/mo`) + encrypted local/private GridFS |
| **Auxiliary LLM / Agent / Email** | Optional local-only mode (`$0/mo` API; or `+$120/mo` if Azure auxiliary enabled) | Azure OpenAI GPT-4o API + Embeddings + ACS Email (`~$120/mo` at 3,000 CXRs/mo) | **Azure OpenAI GPT-4o API** + ACS Email (`~$120/mo`; raw DICOM never leaves LAN for CURV) |
| **One-Time CapEx** | **~$9,500 USD (HK\$74,100)** *(server + 2 TB NAS + UPS + VLAN)* | **~$1,500 USD (HK\$11,700)** *(IaC / VNet Private Link setup)* | **~$5,800 USD (HK\$45,240)** *(Apple Silicon CURV node + UPS + TLS)* |
| **Monthly OpEx (at 3k/mo)** | **~$220 / mo (HK\$1,716)** *(electricity, cooling, IT admin; `$0` VLM API)* | **~$980 / mo [T4] (HK\$7,644)** · **~$2,310 / mo [A100]** | **~$470 / mo (HK\$3,666)** *(Azure App/Cosmos + GPT-4o API + local power)* |
| **36-Month TCO** | **~$17,420 USD (HK\$135,876)** | **~$36,780 USD [T4] (HK\$286,884)** · **~$84,660 [A100]** | **~$22,720 USD (HK\$177,216)** |
| **Cost per Chest X-Ray** | **$0.16 USD (HK\$1.26)** | **$0.34 USD [T4] (HK\$2.66)** · **$0.78 [A100]** | **$0.21 USD (HK\$1.64)** *(~38%–73% cheaper than Cloud)* |
| **PDPO / HA Privacy Compliance** | Excellent — all raw DICOMs & PHI stay strictly internal | Moderate — requires VNet Private Link & BAA | **Strong & Practical** — primary film analysis (`CURV`) runs strictly on-premise |

### Volume Sensitivity Analysis (Amortized 36-Month Cost per Study)

| Monthly Exam Volume | Option A: On-Premise | Option B: Pure Cloud (with GPU VM) | Option C: Hybrid (Recommended) |
| :--- | :--- | :--- | :--- |
| **500 CXR / mo** *(Private Clinic)* | ~$484 / mo ($0.97 / scan) | ~$1,022 / mo ($2.04 / scan [T4]) | **~$410 / mo ($0.82 / scan)** |
| **3,000 CXR / mo** *(Medium Hospital)* | ~$484 / mo ($0.16 / scan) | ~$1,022 / mo ($0.34 / scan [T4]) | **~$631 / mo ($0.21 / scan)** |
| **10,000 CXR / mo** *(Hospital Cluster)* | ~$820 / mo ($0.08 / scan, 2nd node) | ~$2,710 / mo ($0.27 / scan [A100]) | **~$990 / mo ($0.10 / scan)** |

*(Note: Amortized monthly totals spread 36-month CapEx over 36 months: Option A = `$264/mo`, Option B = `$42/mo`, Option C = `$161/mo`.)*

### Tangible vs. Intangible Benefits (for Cost-Benefit Analysis Narrative)
- **Tangible Savings:** Cutting radiologist drafting + double-check time by even **2 minutes per exam** at 36,000 exams/year saves **1,200 clinician hours/year** (~60% of 1 FTE), plus eliminating unnecessary repeat X-rays via the **7-day duplicate check**.
- **Intangible Benefits:** Early critical escalation (pneumothorax/sepsis), reduced anchoring bias via blinded Second Reader, standardized Erect PA CTR guard, and bilingual patient comprehension alignment with Hong Kong **eHealth** standards.

---

## Part D: Evaluation of `28079_CURV_Coherent_Uncertaint.pdf` & Semester 2 Plan

### D.1 What the Paper Is & How It Fits RadAssist AI
- **Citation:** Ziao Wang, Sixing Yan, Kejing Yin, Xiaofeng Zhang, and William K. Cheung. 2025. *CURV: Coherent Uncertainty-Aware Reasoning in Vision-Language Models for X-Ray Report Generation.* NeurIPS 2025 (Hong Kong Baptist University, Dept. of Computer Science; code: `https://github.com/wwwadx/CURV`).
- **Architecture Match:** This is the **exact research model** running in RadAssist's local `CURV-mlx` inference server (`middleware.py`), built on `Qwen-2.5-VL-3B` via 3 stages:
  1. **Uncertainty-Aware SFT** on **112,111** Chest ImaGenome samples annotating visual bounding boxes alongside **Structural Uncertainty** (anatomical certainty in *Findings*) and **Semantic Uncertainty** (diagnostic hedging in *Impression/Comment*, e.g., *"likely"*, *"may"*, *"cannot exclude"*).
  2. **Reasoning Initialization SFT** on **TRACE-CXR** (2,000 curated examples with `<findings>`, `<thinking>`, `<impression>` verified with a board-certified radiologist).
  3. **GRPO Reinforcement Learning** on MIMIC-CXR optimizing 3 rewards: Format ($R_{\text{fmt}}$), Accuracy + Uncertainty ($R_{\text{acc}} = 0.7 R_E + 0.3 R_U$), and Thinking Coherence ($R_{\text{coh}}$ via RadGraph entity Jaccard overlap).
- **Published Benchmark Evidence (justify why RadAssist chose 3B CURV over heavier cloud VLMs):**
  - On **MIMIC-CXR**: `CURV-3B` achieves **ROUGE-L 31.19**, **CheXbert Acc 76.93%**, **CheXbert Micro F1 57.12**, and **RadGraph F1 19.54**, outperforming `MAIRA-2 (7B)` (`17.05`), `HuatuoGPT-Vision (7B)` (`9.06`), and `Gemini 2.5 Pro` (`7.71`).
  - On **Out-of-Domain IU X-Ray**: `CURV-3B` achieves **CheXbert Acc 91.56%**, **Micro F1 74.36**, and **RadGraph F1 25.65** (vs. MAIRA-2 `21.95`), proving strong cross-hospital generalization.

### D.2 Three Actionable Ways CURV Directly Improves Semester 2 Engineering & Evaluation
1. **Architectural Justification (Literature → Design Rationale):** CURV **Section 5 (Limitations)** explicitly notes that the model sees **only the frontal X-ray image** without patient history, vitals, or prior reports, and still requires clinician validation. This academically justifies RadAssist's core ISA contributions: **EHR Reasoner**, **12h Sepsis Monitor**, **Blinded Second Reader**, **LangGraph Guideline Agent**, and **Human Endorsement Gate**.
2. **Two Concrete Semester 2 UI Enhancements:**
   - **Optional `<thinking>` Reasoning Trace Drawer (Radiologist-Only):** Keep `<thinking>` stripped from exports/patients/referring doctors, but give the reviewing radiologist a toggleable *"Show AI Reasoning Trace"* panel for explainability during review.
   - **Uncertainty Highlighter Badges:** Surface CURV's **Structural vs. Semantic Uncertainty** cues visually on hedged sentence tags (`likely`, `possible`, `cannot rule out`, `may represent`) so reviewers prioritize ambiguous findings quickly.
3. **Final Report Evaluation Metric Framework (Semester 2 Quantitative Testing):** Adopt the paper's published **5-criteria LLM-as-a-Judge rubric** (Figures 7–8: *Logical Coherence, Depth of Analysis, Relevance, Evidence-Based, Consistency*, plus *Structural/Semantic Uncertainty*) alongside latency benchmarks and ISA Section 5.2.5 **Black-box API Tests, Stress Tests, and Cross-Browser Tests**.

---

## Part E: ACM References & Section 11 AI Disclosure Template

### E.1 Recommended ACM References (Handbook Section 9, p. 27)

1. Ziao Wang, Sixing Yan, Kejing Yin, Xiaofeng Zhang, and William K. Cheung. 2025. **CURV: Coherent Uncertainty-Aware Reasoning in Vision-Language Models for X-Ray Report Generation.** In *Advances in Neural Information Processing Systems (NeurIPS 2025)*. Retrieved from `https://github.com/wwwadx/CURV`
2. Alistair E. W. Johnson, Tom J. Pollard, Seth J. Berkowitz, Nathaniel R. Greenbaum, Matthew P. Lungren, Chih-ying Deng, Roger G. Mark, and Steven Horng. 2019. **MIMIC-CXR, a de-identified publicly available database of chest radiographs with free-text reports.** *Scientific Data* 6, 1 (2019), 317.
3. Joy T. Wu, Nkechinyere N. Agu, Ismini Lourentzou, Arjun Sharma, Joseph A. Paguio, Jasper S. Yao, Edward C. Dee, William Mitchell, Satyananda Kashyap, Andrea Giovannini, Leo A. Celi, and Mehdi Moradi. 2021. **Chest ImaGenome Dataset for Clinical Reasoning.** In *NeurIPS Datasets and Benchmarks*.
4. Zhihong Chen, Maya Varma, Jean-Benoit Delbrouck, Magdalini Paschali, Louis Blankemeier, Dave Van Veen, Jeya Maria Jose Valanarasu, Alaa Youssef, Joseph Paul Cohen, Eduardo Pontes Reis, et al. 2024. **CheXagent: Towards a Foundation Model for Chest X-Ray Interpretation.** *arXiv preprint arXiv:2401.12208* (2024).
5. NEMA DICOM Standards Committee. 2005–2024. **DICOM PS3.3 — Information Object Definitions (CP-586: Pixel Spacing & Imager Pixel Spacing Calibration in Projection Radiography).** National Electrical Manufacturers Association.
6. Electronic Health Record Office, Health Bureau (HKSAR). 2024. **eHealth Content Standards Guidebook — Appendices XVI (Radiology Examination) & XVII (Investigation Report).** Hong Kong Special Administrative Region Government.

### E.2 Compliant Acknowledgments / Section 11 AI Disclosure Template *(adapt to match your exact usage)*

> **Acknowledgments & Generative AI Disclosure (per HKBU CS FYP Handbook Section 11):**  
> During the implementation and preparation of this project, generative AI tools (including [name exact tool(s), e.g., Google Antigravity / Claude / Gemini / Azure OpenAI GPT-4o]) were used to assist with: (1) coding boilerplate scaffolding, automated test script generation, and debugging support for the Vanilla JS (Vite) / Express application; (2) synthesizing reference technical design notes and UML/Mermaid diagram drafts verified against the implemented codebase; and (3) grammar checking and proofreading author-written paragraphs in this report. All architectural decisions, clinical workflow validations, cost assumptions, and final written prose in this report are the author's own work and have been independently verified by the author.
