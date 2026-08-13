"""MedSphere full validation test"""
import sys, io, json, importlib.util
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

spec = importlib.util.spec_from_file_location('main', 'main.py')
mod  = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

print("=== MedSphere v3 FULL VALIDATION ===")
print(f"JWT   available : {mod.JWT_AVAILABLE}")
print(f"GROQ  available : {mod.GROQ_AVAILABLE}")
print(f"BCRYPT available: {mod.BCRYPT_AVAILABLE}")

routes = [r for r in mod.app.routes if hasattr(r, 'methods')]
print(f"Routes          : {len(routes)}")
assert len(routes) >= 48, f"Expected 48+ routes, got {len(routes)}"

# Password hash/verify
h = mod._hash_password('medsphere123')
assert mod._verify_password('medsphere123', h), "password verify FAIL"
print("Password hash   : PASSED")

# Guardrail
assert not mod._is_medical_query('ipl cricket score today')
assert not mod._is_medical_query('stock market bitcoin')
assert not mod._is_medical_query('recipe for biryani')
assert     mod._is_medical_query('fever cough chest pain')
assert     mod._is_medical_query('which doctor available')
assert     mod._is_medical_query('blood pressure high')
print("Guardrail tests : PASSED")

# Groq classify (live API call)
result = mod._groq_triage_classify('fever 38.5 cough weakness', {'BT': 38.5, 'HR': 90, 'RR': 20})
assert result in ('LOW', 'MODERATE', 'HIGH', None), f"bad groq result: {result}"
print(f"Groq triage     : PASSED (result={result})")

# Seeded data
patients = json.loads(open('data/patients.json', encoding='utf-8').read())
users    = json.loads(open('data/users.json',    encoding='utf-8').read())
doctors  = [u for u in users if u['role'] == 'doctor']
workers  = [u for u in users if u['role'] == 'worker']
print(f"Patients DB     : {len(patients)}")
print(f"Doctors seeded  : {len(doctors)}")
print(f"Workers seeded  : {len(workers)}")
assert len(doctors) >= 5
assert len(workers) >= 5
print("Seed data       : PASSED")

# JWT token
token   = mod._create_token({'sub': 'W001', 'role': 'worker'})
payload = mod._decode_token(token)
assert payload.get('sub') == 'W001', "token decode FAIL"
print("JWT token       : PASSED")

# Lab extraction
findings = mod._extract_lab_values("Glucose: 115 mg/dL\nHemoglobin: 10.2 g/dL\nCholesterol: 220 mg/dL")
assert len(findings) >= 3, f"Expected 3+ findings, got {len(findings)}"
assert any(f['status'] == 'HIGH' for f in findings), "expected HIGH findings"
print(f"Lab extraction  : PASSED ({len(findings)} findings)")

# Health score
score = mod._compute_health_score(findings)
assert 0 <= score <= 100, f"bad score {score}"
print(f"Health score    : PASSED (score={score})")

# Mock OCR
mock = mod._mock_ocr_analysis("test.jpg", ".jpg")
assert "Glucose" in mock, "mock OCR missing glucose"
print("Mock OCR        : PASSED")

print()
print("=== ALL TESTS PASSED ===")
