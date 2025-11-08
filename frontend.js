// frontend.js (Client-side, runs in the browser)

// Element References
const inputText = document.getElementById('inputText');
const analyzeBtn = document.getElementById('analyzeBtn');
const clearBtn = document.getElementById('clearBtn');
const statusDiv = document.getElementById('status');
const statusText = document.getElementById('statusText');
const resultArea = document.getElementById('resultArea');
const langSelect = document.getElementById('langSelect');

// CRITICAL: Replace <YOUR_PROJECT_ID> with the ID from your terminal log (e.g., truthteller-6175f)
const FUNCTION_ENDPOINT = 'http://127.0.0.1:5001/truthteller-6175f/us-central1/verifyApi';


/**
 * Renders the analysis results into the result area.
 * @param {object} data The JSON response from the Cloud Function.
 */
function renderResults(data) {
  const { finalScore, risk, breakdown } = data;

  let badgeClass = '';
  if (risk === 'Low') badgeClass = 'safe';
  else if (risk === 'Medium') badgeClass = 'warn';
  else if (risk === 'High') badgeClass = 'danger';
  else badgeClass = 'danger'; // Critical

  let html = `<div class="score">Risk Level: <span class="badge ${badgeClass}">${risk}</span></div>`;
  html += `<p class="small">Confidence Score: ${finalScore}%</p>`;

  if (breakdown && breakdown.length) {
    html += `<p class="small" style="margin-top:10px;">Analysis Breakdown:</p><ul class="threat-list">`;
    breakdown.forEach(item => html += `<li>${item}</li>`);
    html += `</ul>`;
  }

  resultArea.innerHTML = html;
  resultArea.classList.remove('hidden');
}


// ---------------------------------------------------
// EVENT LISTENERS 
// ---------------------------------------------------

// Clear Button Handler
clearBtn.addEventListener('click', () => {
  inputText.value = '';
  resultArea.innerHTML = '';
  resultArea.classList.add('hidden');
  statusDiv.classList.add('hidden');
  analyzeBtn.disabled = false;
  statusText.textContent = 'Analyzing…'; // Reset status text
});


// Analyze Button Handler
analyzeBtn.addEventListener('click', async () => {
  const text = inputText.value.trim();
  if (!text) return;

  // Capture the selected language
  const lang = langSelect.value;

  // UI State: Disable button, show spinner
  analyzeBtn.disabled = true;
  statusDiv.classList.remove('hidden');
  resultArea.classList.add('hidden');
  statusText.textContent = 'Analyzing… Fetching data...';

  try {
    const response = await fetch(FUNCTION_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Send both text and language to the backend
      body: JSON.stringify({ text: text, lang: lang })
    });

    // Check for a non-200 HTTP status code
    if (!response.ok) {
      const errorDetail = await response.text(); // Get raw text if JSON fails
      console.error("Server HTTP Error:", response.status, errorDetail);
      statusText.textContent = `Analysis failed: Server returned error ${response.status}. Check emulator logs.`;
      return;
    }

    const data = await response.json();

    if (data.error) {
      console.error("Server Response Error:", data.detail);
      statusText.textContent = `Analysis failed: ${data.detail || 'Check server logs.'}`;
      return;
    }

    renderResults(data);

  } catch (error) {
    console.error("API call failed (network/JSON parse):", error);
    statusText.textContent = 'Connection Error: Check console for details or restart emulators.';
  } finally {
    // UI State: Hide spinner, re-enable button
    statusDiv.classList.add('hidden');
    analyzeBtn.disabled = false;
  }
});