import {parseFreeCheckAddress as parse} from '@/lib/free-check-address'
test.each(['600 N Kenilworth Oak Park IL','600 N Kenilworth Oak Park Illinois 60302','600 N Kenilworth Ave Oak Park, IL 60302'])('no comma locality %s',address=>{expect(parse(address)).toMatchObject({streetName:'KENILWORTH',city:'Oak Park',directional:'N'})})
test.each(['600 N Oak Park IL','600 Oak Park Ave','123 W Oak Park Avenue, Chicago IL','600 N Kenilworth Oak Park'])('preserves ambiguous/street name %s',a=>{expect(parse(a).city).not.toBe('Oak Park')})
test('does not override explicit locality',()=>expect(parse('600 N Kenilworth Oak Park IL','Chicago').city).toBe('Chicago'))
