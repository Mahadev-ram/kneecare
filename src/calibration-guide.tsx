export function CalibrationGuide() {
  return <section className="panel calibration-guide">
    <h2>Mount and calibrate on a bench</h2>
    <svg viewBox="0 0 400 190" role="img" aria-label="Straight aligned IMUs and bent hinge with thigh fixed, board faces and axes marked">
      <g fill="currentColor" fontSize="10">
        <text x="12" y="16">Straight reference</text><text x="210" y="16">45 degree bench hold</text>
        <text x="14" y="81">Thigh sensor</text><text x="113" y="81">Shin sensor</text>
        <text x="75" y="130">Knee hinge</text><text x="140" y="114">Foot →</text>
        <text x="215" y="81">Thigh fixed</text><text x="307" y="144">Shin sensor</text>
        <text x="265" y="130">Hinge</text><text x="342" y="159">Foot ↘</text>
        <text x="14" y="174">Blue rectangles show the board faces. Match the marked axes at zero.</text>
      </g>
      <path d="M12 100H181 M212 100H289L352 163" fill="none" stroke="currentColor" strokeWidth="7" />
      <g fill="#101d32" stroke="#83d7fc" strokeWidth="2"><circle cx="89" cy="100" r="7" /><circle cx="289" cy="100" r="7" /></g>
      {[{x:35,y:96,r:0},{x:131,y:96,r:0},{x:235,y:96,r:0},{x:323,y:130,r:45}].map(({x,y,r}) =>
        <g key={x} transform={'translate('+x+' '+y+') rotate('+r+')'}>
          <rect x="-14" y="-8" width="28" height="16" rx="3" fill="#2581a2" />
          <rect x="-4" y="-4" width="8" height="8" fill="#142338" />
          <path d="M-8 -12H11l-4 -3m4 3l-4 3 M-9 -11v-15l-3 4m3 -4l3 4" fill="none" stroke="#90e1f7" />
          <text x="13" y="-10" fill="currentColor" fontSize="8">X</text><text x="-15" y="-28" fill="currentColor" fontSize="8">Y</text>
        </g>)}
    </svg>
    <ol>
      <li>Secure the boards and wires so neither board can slide or rotate.</li>
      <li>Hold the hinge straight and still. Send <kbd>z</kbd> in the ESP32 Serial Monitor at 115200 baud and wait for calibration.</li>
      <li>Keep the thigh fixed. Use a protractor to set 45 degrees, hold, compare the estimate, then return to straight.</li>
      <li>Unload all FSRs and send <kbd>f</kbd> in Serial Monitor. Once calibration finishes, press each channel separately. Contact turns on at 45 mV above baseline and releases below 36 mV.</li>
    </ol>
    <p>Loose wires can interrupt readings. A moving mount changes the sensor orientation, even when the hinge stays still. The gravity-based estimate depends on posture. Rolling or side-lying can change which movements it can observe. Use the protractor comparison as a prototype bench check.</p>
  </section>
}
