# KeliLeliBot MT5 Bridge

Ky sherbim lidh dashboard-in KeliLeliBot me nje terminal MetaTrader 5 qe eshte i hapur dhe i loguar ne llogarine tende.

## Siguria
- Mos vendos fjalekalimin MT5 ne Vercel, ne browser ose ne GitHub.
- Hyr ne llogarine MT5 direkt nga terminali ne Windows/VPS.
- Perdore bridge vetem pas HTTPS/reverse proxy ose tunnel privat. Mos ekspozo portin 8000 publikisht pa HTTPS dhe firewall.
- Vendos nje API_TOKEN te gjate e unik. E njejta vlere vendoset ne Vercel si MT5_SERVICE_TOKEN.
- Provoje fillimisht ne llogari demo. Mbyllja e pozicioneve eshte urdher real ne broker.

## Instalimi ne Windows/VPS
1. Instalo Python 3.11 ose 3.12 (64-bit) dhe MetaTrader 5 nga brokeri.
2. Hyr ne MT5 me llogarine tende dhe mbaje terminalin aktiv.
3. Ne kete folder ekzekuto ne PowerShell: py -3.12 -m venv .venv ; .\\.venv\\Scripts\\Activate.ps1 ; pip install -r requirements.txt ; Copy-Item .env.example .env
4. Vendos API_TOKEN ne .env. Mos e dergo tokenin ne chat dhe mos e bej commit.
5. Nis sherbimin lokalisht: uvicorn main:app --host 127.0.0.1 --port 8000
6. Publiko localhost:8000 permes nje HTTPS tunnel/reverse proxy me autentikim dhe firewall.
7. Ne Vercel Environment Variables vendos MT5_SERVICE_URL (URL HTTPS e bridge), MT5_SERVICE_TOKEN (i njejti API_TOKEN) dhe ACCESS_ADMIN_SECRET (sekreti ekzistues i login-it).

## Sjellja e Auto Close
Dashboard-i ben polling cdo 2 sekonda vetem kur faqja eshte aktive/visible dhe Auto Close eshte ON. Nuk ka monitorim ne background. Kur faqja mbyllet ose kalon ne background, browser-i nuk dergon me kerkesa. Pozicionet mbeten te hapura.

Auto Close mbyll vetem pozicionet manuale (magic=0), jo pozicionet e Expert Advisors te tjere. Objektivi llogaritet ne monedhen e llogarise MT5 dhe perfshin profit + swap; komisionet mund te mos perfshihen. "Per position" mbyll secilin pozicion kur arrin objektivin; "All positions together" mbyll te gjitha pozicionet manuale kur fitimi i kombinuar arrin objektivin.
