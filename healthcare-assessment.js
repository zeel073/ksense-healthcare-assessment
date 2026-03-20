const https = require('https');

// Configuration
const API_KEY = 'ak_2d31bdd90ebe3d38c1f2c1c0d2cd96e4a592e0225dfdbee5';
const BASE_URL = 'https://assessment.ksensetech.com/api';

// Utility function for HTTPS requests with retry logic
function makeRequest(url, options = {}, retries = 3) {
  return new Promise((resolve, reject) => {
    const attemptRequest = (attemptsLeft) => {
      const urlObj = new URL(url);
      const requestOptions = {
        hostname: urlObj.hostname,
        path: urlObj.pathname + urlObj.search,
        method: options.method || 'GET',
        headers: {
          'x-api-key': API_KEY,
          'Content-Type': 'application/json',
          ...options.headers
        }
      };

      const req = https.request(requestOptions, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            resolve({ status: res.statusCode, data: parsed });
          } catch (e) {
            resolve({ status: res.statusCode, data });
          }
        });
      });

      req.on('error', (err) => {
        if (attemptsLeft > 0) {
          console.log(`Request failed, retrying... (${attemptsLeft} attempts left)`);
          setTimeout(() => attemptRequest(attemptsLeft - 1), 1000);
        } else {
          reject(err);
        }
      });

      if (options.body) {
        req.write(JSON.stringify(options.body));
      }

      req.end();
    };

    attemptRequest(retries);
  });
}

// Risk scoring functions
function parseBloodPressure(bpString) {
  if (!bpString || typeof bpString !== 'string') return null;
  
  const parts = bpString.split('/').map(p => p.trim());
  if (parts.length !== 2) return null;
  
  const systolic = parseInt(parts[0], 10);
  const diastolic = parseInt(parts[1], 10);
  
  if (isNaN(systolic) || isNaN(diastolic)) return null;
  
  return { systolic, diastolic };
}

function calculateBPRisk(bpString) {
  const bp = parseBloodPressure(bpString);
  if (!bp) return 0; // Invalid/Missing Data
  
  const { systolic, diastolic } = bp;
  
  // Stage 2: Systolic ≥140 OR Diastolic ≥90
  if (systolic >= 140 || diastolic >= 90) return 4;
  
  // Stage 1: Systolic 130-139 OR Diastolic 80-89
  if ((systolic >= 130 && systolic <= 139) || (diastolic >= 80 && diastolic <= 89)) return 3;
  
  // Elevated: Systolic 120-129 AND Diastolic <80
  if ((systolic >= 120 && systolic <= 129) && diastolic < 80) return 2;
  
  // Normal: Systolic <120 AND Diastolic <80
  if (systolic < 120 && diastolic < 80) return 1;
  
  return 0;
}

function calculateTemperatureRisk(temp) {
  if (temp === null || temp === undefined || temp === '') return 0;
  
  const tempNum = parseFloat(temp);
  if (isNaN(tempNum)) return 0; // Invalid/Missing Data
  
  if (tempNum >= 101.0) return 2; // High Fever
  if (tempNum >= 99.6) return 1;  // Low Fever
  return 0; // Normal
}

function calculateAgeRisk(age) {
  if (age === null || age === undefined || age === '') return 0;
  
  const ageNum = parseInt(age, 10);
  if (isNaN(ageNum)) return 0; // Invalid/Missing Data
  
  if (ageNum > 65) return 2;        // Over 65
  if (ageNum >= 40 && ageNum <= 65) return 1; // 40-65
  if (ageNum < 40) return 1;        // Under 40
  
  return 0;
}

function calculateTotalRisk(patient) {
  const bpRisk = calculateBPRisk(patient.blood_pressure);
  const tempRisk = calculateTemperatureRisk(patient.temperature);
  const ageRisk = calculateAgeRisk(patient.age);
  return bpRisk + tempRisk + ageRisk;
}

function hasDataQualityIssues(patient) {
  // Check for missing or invalid BP
  if (!patient.blood_pressure || parseBloodPressure(patient.blood_pressure) === null) {
    return true;
  }
  
  // Check for missing or invalid Age
  if (patient.age === null || patient.age === undefined || patient.age === '') {
    return true;
  }
  const ageNum = parseInt(patient.age, 10);
  if (isNaN(ageNum)) {
    return true;
  }
  
  // Check for missing or invalid Temperature
  if (patient.temperature === null || patient.temperature === undefined || patient.temperature === '') {
    return true;
  }
  const tempNum = parseFloat(patient.temperature);
  if (isNaN(tempNum)) {
    return true;
  }
  
  return false;
}

// Main assessment function
async function runAssessment() {
  console.log('🏥 Healthcare API Assessment Started\n');
  
  try {
    // Fetch all patient data
    console.log('📥 Fetching patient data...');
    let allPatients = [];
    let page = 1;
    let hasMore = true;
    
    while (hasMore) {
      const url = `${BASE_URL}/patients?page=${page}&limit=20`;
      console.log(`  Fetching page ${page}...`);
      
      const response = await makeRequest(url);
      
      if (response.status === 200 && response.data.data) {
        allPatients = allPatients.concat(response.data.data);
        
        if (response.data.pagination) {
          hasMore = response.data.pagination.hasNext || false;
          console.log(`  ✓ Retrieved ${response.data.data.length} patients (Total so far: ${allPatients.length})`);
        } else {
          hasMore = false;
        }
      } else if (response.status === 429) {
        console.log('  ⚠️  Rate limited, waiting before retry...');
        await new Promise(r => setTimeout(r, 2000));
        continue;
      } else {
        console.log(`  ⚠️  Unexpected status: ${response.status}`);
        hasMore = false;
      }
      
      page++;
    }
    
    console.log(`\n✅ Total patients fetched: ${allPatients.length}\n`);
    
    // Analyze patients
    const highRiskPatients = [];
    const feverPatients = [];
    const dataQualityIssues = [];
    
    console.log('📊 Analyzing patient data...\n');
    
    for (const patient of allPatients) {
      const totalRisk = calculateTotalRisk(patient);
      const temp = parseFloat(patient.temperature) || 0;
      const hasIssues = hasDataQualityIssues(patient);
      
      // Check high-risk (total risk ≥ 4)
      if (totalRisk >= 4) {
        highRiskPatients.push(patient.patient_id);
      }
      
      // Check fever (temperature ≥ 99.6°F)
      if (temp >= 99.6) {
        feverPatients.push(patient.patient_id);
      }
      
      // Check data quality issues
      if (hasIssues) {
        dataQualityIssues.push(patient.patient_id);
      }
    }
    
    console.log(`📈 Analysis Results:`);
    console.log(`  • High-risk patients (score ≥ 4): ${highRiskPatients.length}`);
    console.log(`  • Fever patients (temp ≥ 99.6°F): ${feverPatients.length}`);
    console.log(`  • Data quality issues: ${dataQualityIssues.length}\n`);
    
    // Submit results
    console.log('📤 Submitting assessment results...\n');
    
    const submissionBody = {
      high_risk_patients: highRiskPatients,
      fever_patients: feverPatients,
      data_quality_issues: dataQualityIssues
    };
    
    const submitResponse = await makeRequest(
      `${BASE_URL}/submit-assessment`,
      {
        method: 'POST',
        body: submissionBody
      }
    );
    
    if (submitResponse.status === 200) {
      const result = submitResponse.data;
      console.log('🎯 Assessment Submission Successful!\n');
      console.log(`Score: ${result.results.score || result.results.percentage}%`);
      console.log(`Status: ${result.results.status}\n`);
      
      if (result.results.breakdown) {
        console.log('Breakdown:');
        console.log(`  High-Risk: ${result.results.breakdown.high_risk.score}/${result.results.breakdown.high_risk.max}`);
        console.log(`  Fever: ${result.results.breakdown.fever.score}/${result.results.breakdown.fever.max}`);
        console.log(`  Data Quality: ${result.results.breakdown.data_quality.score}/${result.results.breakdown.data_quality.max}\n`);
      }
      
      if (result.results.feedback) {
        console.log('Feedback:');
        if (result.results.feedback.strengths) {
          console.log('Strengths:');
          result.results.feedback.strengths.forEach(s => console.log(`  ${s}`));
        }
        if (result.results.feedback.issues) {
          console.log('Issues:');
          result.results.feedback.issues.forEach(i => console.log(`  ${i}`));
        }
      }
      
      console.log(`\nAttempts remaining: ${result.results.remaining_attempts}`);
    } else {
      console.log(`❌ Submission failed with status: ${submitResponse.status}`);
      console.log(JSON.stringify(submitResponse.data, null, 2));
    }
    
  } catch (error) {
    console.error('❌ Error during assessment:', error.message);
  }
}

// Run the assessment
runAssessment();
