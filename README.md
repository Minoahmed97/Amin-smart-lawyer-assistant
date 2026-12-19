<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/fa2e241c-6cf6-4284-bb4b-a38920729495

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`


## النسخة الشخصية المحلية

- تسجيل الدخول يتم بمتغيري Vercel: `APP_LOGIN_USERNAME` و`APP_LOGIN_PASSWORD`.
- يجب ضبط `APP_ENCRYPTION_KEY` بقيمة عشوائية قوية لا تقل عن 32 حرفًا لتوقيع جلسات الدخول.
- ملفات القضايا تُحفظ محليًا في IndexedDB على جهاز المستخدم، ولا تُرسل إلى مسار `/api/cases`.
- هذه النسخة لا تتيح التسجيل أو الحسابات المتعددة.
