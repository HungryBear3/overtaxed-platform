/** @jest-environment node */
import fs from 'node:fs'
import base from '../fixtures/vercel-release1217-base.json'
it('adds only the exact release branch deployment suppression to the pinned main config',()=>{
 const actual=JSON.parse(fs.readFileSync('vercel.json','utf8'))
 expect(actual.git.deploymentEnabled['feat/ot-release1217']).toBe(false)
 delete actual.git.deploymentEnabled['feat/ot-release1217']
 expect(actual).toEqual(base)
})
