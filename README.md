# Chess AI Arena

אפליקציית שחמט התומכת באדם מול AI ובמשחק AI מול AI. לכל צבע אפשר לבחור בנפרד:

- אדם
- ChatGPT (מנוע Minimax מקומי)
- Google Gemini
- xAI Grok
- Anthropic Claude

השרת בודק כל מהלך שמוחזר ממודל מול חוקי השחמט. תשובה לא חוקית נשלחת לניסיון תיקון נוסף, ומפתח API לעולם אינו נשלח לדפדפן.

## הרצה מקומית

דרישות: Python 3.10 ומעלה ו-Node.js.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-windows.txt
```

הקובץ `requirements-windows.txt` מתקין גם את `truststore`. הוא מאפשר ל-Python
להשתמש במאגר התעודות המאובטח של Windows ולפתור שגיאות
`CERTIFICATE_VERIFY_FAILED` ברשתות עם מסנן תעודות ארגוני. בהתקנה קיימת אפשר
להתקין אותו בנפרד ולהפעיל מחדש את השרת:

```powershell
python -m pip install truststore
```

השרת ישתמש אוטומטית במאגר התעודות המאובטח של Windows. אין לבטל אימות SSL.

FastAPI קורא משתני סביבה של התהליך. קובץ `.env.example` מרכז את שמות המשתנים, ואת הערכים האמיתיים מגדירים בחלון PowerShell לפני ההרצה:

```powershell
$env:GEMINI_API_KEY="המפתח-שלך"
$env:XAI_API_KEY="המפתח-שלך"
$env:ANTHROPIC_API_KEY="המפתח-שלך"
python -m uvicorn server:app --reload --port 8000
```

בחלון נוסף:

```powershell
cd UI\frontend
npm install
npm run dev
```

פותחים `http://localhost:5173`. הספקים שמפתחיהם לא הוגדרו יסומנו כ־"חסר מפתח"; ChatGPT המקומי זמין תמיד.

## יצירת מפתחות API

### Gemini

1. נכנסים ל-[Google AI Studio](https://aistudio.google.com/apikey) עם חשבון Google.
2. מאשרים את תנאי השימוש. משתמש חדש מקבל בדרך כלל פרויקט ברירת מחדל; אחרת מייבאים או יוצרים פרויקט Google Cloud.
3. בוחרים **Create API key**, מעתיקים את המפתח ושומרים אותו כ־`GEMINI_API_KEY`.
4. מומלץ להשתמש במפתח החדש מסוג Authorization/מפתח מוגבל ל-Gemini API ולבדוק מכסות וחיוב.

תיעוד רשמי: [Using Gemini API keys](https://ai.google.dev/gemini-api/docs/api-key).

### Grok

1. נרשמים ל-[xAI Console](https://console.x.ai/).
2. יוצרים Team או בוחרים Team קיים ומגדירים חיוב/קרדיטים לפי דרישת החשבון.
3. נכנסים ל־**API Keys**, לוחצים **Create API Key**, ומעתיקים את המפתח בזמן היצירה.
4. שומרים אותו כ־`XAI_API_KEY` ומגדירים מגבלת הוצאה מתאימה.

תיעוד רשמי: [xAI Quickstart](https://docs.x.ai/developers/quickstart) ו-[API security](https://docs.x.ai/console/faq/security).

### Claude

1. יוצרים חשבון ב-[Claude Console](https://console.anthropic.com/).
2. יוצרים או בוחרים Workspace ומגדירים חיוב/קרדיטים לפי דרישת החשבון.
3. בלשונית **API Keys** לוחצים **Create Key**, נותנים שם למפתח ומעתיקים אותו.
4. שומרים אותו כ־`ANTHROPIC_API_KEY`. אפשר להגדיר מגבלת הוצאה ל-Workspace.

תיעוד רשמי: [Claude API quickstart](https://platform.claude.com/docs/en/get-started) ו-[ניהול מפתחות ב-Workspace](https://support.claude.com/en/articles/9796807-creating-and-managing-workspaces-in-the-claude-console).

> אין להדביק מפתחות בקוד, ב־React, ב־GitHub Actions log או בהודעת commit. אם מפתח דלף, מבטלים אותו מיד ויוצרים חדש. משחק AI מול AI מבצע קריאת API בכל תור ועלול לצבור עלות.

## בדיקת חיבור ועדכון המודלים

ברירת המחדל של OpenAI היא `gpt-6-luna` (Responses API, ללא reasoning נוסף).
ברירת המחדל של Claude היא `claude-haiku-5-5` (Messages API, ללא thinking וללא
temperature). משתני הסביבה `OPENAI_MODEL` ו-`ANTHROPIC_MODEL` ממשיכים לאפשר
בחירה מפורשת של מודל אחר; אם הוגדר ערך ישן, יש לעדכן אותו או להסיר את ההגדרה
כדי להשתמש בברירת המחדל החדשה. למבחן מודלים חזק יותר אפשר לבחור
`OPENAI_MODEL=gpt-6.2-sol` ו-`ANTHROPIC_MODEL=claude-sonnet-5-6`.
שניהם משתמשים ב-reasoning/effort ברמה low ותקרת 1536 טוקני פלט למסע;
Sonnet 5.6 דורש adaptive thinking ואינו מקבל temperature.
הדגמים החזקים יקרים יותר (יש לבדוק מחיר, תקציב ומגבלות אצל הספק).
פריסה קיימת ב-Vercel דורשת Redeploy אחרי
עדכון משתני סביבה. מפתח API אינו מבטיח גישה לכל מודל ואינו תחליף לחשבון API
עם קרדיטים והרשאות.

- 401: לבדוק אם המפתח תקף.
- 404: לוודא ששם המודל נכון ושהוא זמין לפרויקט של המפתח.
- 400: לבדוק פרמטרים והרשאות חשבון; אם הספק מזהה בעיית קרדיטים, תופיע הודעה נפרדת.
- 429: לבדוק מכסות וקצב קריאות; לא לבצע לחיצות חוזרות ללא צורך.

בדיקת החיבור משתמשת באותה בניית בקשת מסע כמו המשחק, ללא החלפה אוטומטית
בספק אחר. פרטי התגובה הגולמיים של הספק אינם מוחזרים לדפדפן. בשרת נרשמים
הספק, הסטטוס, התיאור המסווג ומזהה הבקשה אם הוא זמין ובפורמט תקין.
OpenRouter Free אינו עובר למודל בתשלום במקרה שלא נמצא מודל חינמי.

תיעוד: [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna),
[Claude Haiku 5.5 migration](https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide).

## העלאה ל-GitHub ופרסום

GitHub יכול לאחסן את הקוד, ו-GitHub Pages יכול לארח את תיקיית ה־frontend הסטטית. GitHub Pages **אינו מריץ FastAPI ואינו מקום בטוח למפתחות API**. לפרויקט מלא דרושים שני יעדים:

1. **Backend** — פריסת תיקיית השורש ב-Render, Railway או שירות Python דומה. פקודת ההפעלה:

   ```text
   uvicorn server:app --host 0.0.0.0 --port $PORT
   ```

   מוסיפים בשירות את `GEMINI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY`, ואת:

   ```text
   ALLOWED_ORIGINS=https://YOUR_GITHUB_USER.github.io
   ```

2. **Frontend** — לפני בניית GitHub Pages מגדירים:

   ```text
   VITE_API_URL=https://YOUR-BACKEND.example.com
   ```

   ב־`UI/frontend/vite.config.js` יש לוודא שהערך `base` זהה לשם ה-repository, למשל `/chessProjectGPT/`.

לפני `git push`, מריצים:

```powershell
python -m py_compile server.py ai_providers.py
cd UI\frontend
npm run lint
npm run build
```

באתר ציבורי כל מבקר יכול להפעיל קריאות דרך השרת שלך. CORS אינו מנגנון הרשאה מלא, ולכן מומלץ להגדיר אצל כל ספק תקציב ומכסות, ולהוסיף rate limiting לפני שיתוף האתר לקהל רחב.
