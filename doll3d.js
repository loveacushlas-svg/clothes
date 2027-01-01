/* ============================================================================
   doll3d.js — 電子衣帽間 3D 人偶（Three.js r160；V3.3 原型像似/去積木感（雙臂垂放、純橢圓有機截面、頂點柔影、圓框眼鏡、寬鬆毛衣+長裙原型穿搭）GLB 模板（GLTFLoader 已內嵌，不需 addons/） model.glb＋App 端客製化（面罩/髮型覆蓋/頂點變形/貼圖換色），
   載入前/失敗時使用程序化人偶；衣物殼依模型地標包覆烘焙服裝）
   ----------------------------------------------------------------------------
   公開 API（window.Doll3D，模組載入時自動 init 並呼叫 window.onDoll3DReady）：
     available            WebGL 是否可用（boolean，不丟例外）
     init()               建立 renderer/scene 並掛到 #glHost，回傳 true/false
     update()             依 window.WardrobeApp 狀態重建人偶+衣物（RAF 合併）
     setMode('dress'|'custom')  在 #glHost / #customGlHost 間搬移 canvas
     setClose(bool)       客製化特寫（頭肩）/ 全身取景
     setAutoRotate(bool)  自動旋轉
     resetView()          旋轉歸零、縮放回復預設
     resize()             依目前 host 尺寸重設 renderer 與取景
     snapshot({width,height,close,transparent})  離屏渲染回傳 PNG dataURL
     debugInfo()          {meshes, triangles, rotY, mode, close}
   Node 具名匯出（無 document 也可跑，材質改用純色）：
     buildDollGroup(doll, wornItems, helpers) -> THREE.Group
     bodyMetrics(doll) -> 身體地標/半徑（衣物與身體共用同一組數字）
   座標：Y 向上、腳底 y=0、正面 +Z、頭頂約 7.18（遊戲感比例，頭略大、頸短）。
   ========================================================================== */
import * as THREE from './three.module.js';

/* ==== 內嵌 BufferGeometryUtils + GLTFLoader（Three.js r160 examples，MIT）====
   V3.2.1 起內嵌於 doll3d.js，不再需要 addons/ 資料夾，避免 GitHub 上傳漏掉子資料夾導致整個 3D 模組載入失敗。 */
const { BufferAttribute, BufferGeometry, Float32BufferAttribute, InstancedBufferAttribute, InterleavedBuffer, InterleavedBufferAttribute, TriangleFanDrawMode, TriangleStripDrawMode, TrianglesDrawMode, Vector3, AnimationClip, Bone, Box3, ClampToEdgeWrapping, Color, ColorManagement, DirectionalLight, DoubleSide, FileLoader, FrontSide, Group, ImageBitmapLoader, InstancedMesh, Interpolant, InterpolateDiscrete, InterpolateLinear, Line, LineBasicMaterial, LineLoop, LineSegments, LinearFilter, LinearMipmapLinearFilter, LinearMipmapNearestFilter, LinearSRGBColorSpace, Loader, LoaderUtils, Material, MathUtils, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, MirroredRepeatWrapping, NearestFilter, NearestMipmapLinearFilter, NearestMipmapNearestFilter, NumberKeyframeTrack, Object3D, OrthographicCamera, PerspectiveCamera, PointLight, Points, PointsMaterial, PropertyBinding, Quaternion, QuaternionKeyframeTrack, RepeatWrapping, Skeleton, SkinnedMesh, Sphere, SpotLight, Texture, TextureLoader, Vector2, VectorKeyframeTrack, SRGBColorSpace } = THREE;

/* ---- BufferGeometryUtils（內嵌）---- */
function computeMikkTSpaceTangents( geometry, MikkTSpace, negateSign = true ) {

	if ( ! MikkTSpace || ! MikkTSpace.isReady ) {

		throw new Error( 'BufferGeometryUtils: Initialized MikkTSpace library required.' );

	}

	if ( ! geometry.hasAttribute( 'position' ) || ! geometry.hasAttribute( 'normal' ) || ! geometry.hasAttribute( 'uv' ) ) {

		throw new Error( 'BufferGeometryUtils: Tangents require "position", "normal", and "uv" attributes.' );

	}

	function getAttributeArray( attribute ) {

		if ( attribute.normalized || attribute.isInterleavedBufferAttribute ) {

			const dstArray = new Float32Array( attribute.count * attribute.itemSize );

			for ( let i = 0, j = 0; i < attribute.count; i ++ ) {

				dstArray[ j ++ ] = attribute.getX( i );
				dstArray[ j ++ ] = attribute.getY( i );

				if ( attribute.itemSize > 2 ) {

					dstArray[ j ++ ] = attribute.getZ( i );

				}

			}

			return dstArray;

		}

		if ( attribute.array instanceof Float32Array ) {

			return attribute.array;

		}

		return new Float32Array( attribute.array );

	}

	// MikkTSpace algorithm requires non-indexed input.

	const _geometry = geometry.index ? geometry.toNonIndexed() : geometry;

	// Compute vertex tangents.

	const tangents = MikkTSpace.generateTangents(

		getAttributeArray( _geometry.attributes.position ),
		getAttributeArray( _geometry.attributes.normal ),
		getAttributeArray( _geometry.attributes.uv )

	);

	// Texture coordinate convention of glTF differs from the apparent
	// default of the MikkTSpace library; .w component must be flipped.

	if ( negateSign ) {

		for ( let i = 3; i < tangents.length; i += 4 ) {

			tangents[ i ] *= - 1;

		}

	}

	//

	_geometry.setAttribute( 'tangent', new BufferAttribute( tangents, 4 ) );

	if ( geometry !== _geometry ) {

		geometry.copy( _geometry );

	}

	return geometry;

}

/**
 * @param  {Array<BufferGeometry>} geometries
 * @param  {Boolean} useGroups
 * @return {BufferGeometry}
 */
function mergeGeometries( geometries, useGroups = false ) {

	const isIndexed = geometries[ 0 ].index !== null;

	const attributesUsed = new Set( Object.keys( geometries[ 0 ].attributes ) );
	const morphAttributesUsed = new Set( Object.keys( geometries[ 0 ].morphAttributes ) );

	const attributes = {};
	const morphAttributes = {};

	const morphTargetsRelative = geometries[ 0 ].morphTargetsRelative;

	const mergedGeometry = new BufferGeometry();

	let offset = 0;

	for ( let i = 0; i < geometries.length; ++ i ) {

		const geometry = geometries[ i ];
		let attributesCount = 0;

		// ensure that all geometries are indexed, or none

		if ( isIndexed !== ( geometry.index !== null ) ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. All geometries must have compatible attributes; make sure index attribute exists among all geometries, or in none of them.' );
			return null;

		}

		// gather attributes, exit early if they're different

		for ( const name in geometry.attributes ) {

			if ( ! attributesUsed.has( name ) ) {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. All geometries must have compatible attributes; make sure "' + name + '" attribute exists among all geometries, or in none of them.' );
				return null;

			}

			if ( attributes[ name ] === undefined ) attributes[ name ] = [];

			attributes[ name ].push( geometry.attributes[ name ] );

			attributesCount ++;

		}

		// ensure geometries have the same number of attributes

		if ( attributesCount !== attributesUsed.size ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. Make sure all geometries have the same number of attributes.' );
			return null;

		}

		// gather morph attributes, exit early if they're different

		if ( morphTargetsRelative !== geometry.morphTargetsRelative ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. .morphTargetsRelative must be consistent throughout all geometries.' );
			return null;

		}

		for ( const name in geometry.morphAttributes ) {

			if ( ! morphAttributesUsed.has( name ) ) {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '.  .morphAttributes must be consistent throughout all geometries.' );
				return null;

			}

			if ( morphAttributes[ name ] === undefined ) morphAttributes[ name ] = [];

			morphAttributes[ name ].push( geometry.morphAttributes[ name ] );

		}

		if ( useGroups ) {

			let count;

			if ( isIndexed ) {

				count = geometry.index.count;

			} else if ( geometry.attributes.position !== undefined ) {

				count = geometry.attributes.position.count;

			} else {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. The geometry must have either an index or a position attribute' );
				return null;

			}

			mergedGeometry.addGroup( offset, count, i );

			offset += count;

		}

	}

	// merge indices

	if ( isIndexed ) {

		let indexOffset = 0;
		const mergedIndex = [];

		for ( let i = 0; i < geometries.length; ++ i ) {

			const index = geometries[ i ].index;

			for ( let j = 0; j < index.count; ++ j ) {

				mergedIndex.push( index.getX( j ) + indexOffset );

			}

			indexOffset += geometries[ i ].attributes.position.count;

		}

		mergedGeometry.setIndex( mergedIndex );

	}

	// merge attributes

	for ( const name in attributes ) {

		const mergedAttribute = mergeAttributes( attributes[ name ] );

		if ( ! mergedAttribute ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the ' + name + ' attribute.' );
			return null;

		}

		mergedGeometry.setAttribute( name, mergedAttribute );

	}

	// merge morph attributes

	for ( const name in morphAttributes ) {

		const numMorphTargets = morphAttributes[ name ][ 0 ].length;

		if ( numMorphTargets === 0 ) break;

		mergedGeometry.morphAttributes = mergedGeometry.morphAttributes || {};
		mergedGeometry.morphAttributes[ name ] = [];

		for ( let i = 0; i < numMorphTargets; ++ i ) {

			const morphAttributesToMerge = [];

			for ( let j = 0; j < morphAttributes[ name ].length; ++ j ) {

				morphAttributesToMerge.push( morphAttributes[ name ][ j ][ i ] );

			}

			const mergedMorphAttribute = mergeAttributes( morphAttributesToMerge );

			if ( ! mergedMorphAttribute ) {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the ' + name + ' morphAttribute.' );
				return null;

			}

			mergedGeometry.morphAttributes[ name ].push( mergedMorphAttribute );

		}

	}

	return mergedGeometry;

}

/**
 * @param {Array<BufferAttribute>} attributes
 * @return {BufferAttribute}
 */
function mergeAttributes( attributes ) {

	let TypedArray;
	let itemSize;
	let normalized;
	let gpuType = - 1;
	let arrayLength = 0;

	for ( let i = 0; i < attributes.length; ++ i ) {

		const attribute = attributes[ i ];

		if ( attribute.isInterleavedBufferAttribute ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. InterleavedBufferAttributes are not supported.' );
			return null;

		}

		if ( TypedArray === undefined ) TypedArray = attribute.array.constructor;
		if ( TypedArray !== attribute.array.constructor ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.array must be of consistent array types across matching attributes.' );
			return null;

		}

		if ( itemSize === undefined ) itemSize = attribute.itemSize;
		if ( itemSize !== attribute.itemSize ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.itemSize must be consistent across matching attributes.' );
			return null;

		}

		if ( normalized === undefined ) normalized = attribute.normalized;
		if ( normalized !== attribute.normalized ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.normalized must be consistent across matching attributes.' );
			return null;

		}

		if ( gpuType === - 1 ) gpuType = attribute.gpuType;
		if ( gpuType !== attribute.gpuType ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.gpuType must be consistent across matching attributes.' );
			return null;

		}

		arrayLength += attribute.array.length;

	}

	const array = new TypedArray( arrayLength );
	let offset = 0;

	for ( let i = 0; i < attributes.length; ++ i ) {

		array.set( attributes[ i ].array, offset );

		offset += attributes[ i ].array.length;

	}

	const result = new BufferAttribute( array, itemSize, normalized );
	if ( gpuType !== undefined ) {

		result.gpuType = gpuType;

	}

	return result;

}

/**
 * @param {BufferAttribute}
 * @return {BufferAttribute}
 */
function deepCloneAttribute( attribute ) {

	if ( attribute.isInstancedInterleavedBufferAttribute || attribute.isInterleavedBufferAttribute ) {

		return deinterleaveAttribute( attribute );

	}

	if ( attribute.isInstancedBufferAttribute ) {

		return new InstancedBufferAttribute().copy( attribute );

	}

	return new BufferAttribute().copy( attribute );

}

/**
 * @param {Array<BufferAttribute>} attributes
 * @return {Array<InterleavedBufferAttribute>}
 */
function interleaveAttributes( attributes ) {

	// Interleaves the provided attributes into an InterleavedBuffer and returns
	// a set of InterleavedBufferAttributes for each attribute
	let TypedArray;
	let arrayLength = 0;
	let stride = 0;

	// calculate the length and type of the interleavedBuffer
	for ( let i = 0, l = attributes.length; i < l; ++ i ) {

		const attribute = attributes[ i ];

		if ( TypedArray === undefined ) TypedArray = attribute.array.constructor;
		if ( TypedArray !== attribute.array.constructor ) {

			console.error( 'AttributeBuffers of different types cannot be interleaved' );
			return null;

		}

		arrayLength += attribute.array.length;
		stride += attribute.itemSize;

	}

	// Create the set of buffer attributes
	const interleavedBuffer = new InterleavedBuffer( new TypedArray( arrayLength ), stride );
	let offset = 0;
	const res = [];
	const getters = [ 'getX', 'getY', 'getZ', 'getW' ];
	const setters = [ 'setX', 'setY', 'setZ', 'setW' ];

	for ( let j = 0, l = attributes.length; j < l; j ++ ) {

		const attribute = attributes[ j ];
		const itemSize = attribute.itemSize;
		const count = attribute.count;
		const iba = new InterleavedBufferAttribute( interleavedBuffer, itemSize, offset, attribute.normalized );
		res.push( iba );

		offset += itemSize;

		// Move the data for each attribute into the new interleavedBuffer
		// at the appropriate offset
		for ( let c = 0; c < count; c ++ ) {

			for ( let k = 0; k < itemSize; k ++ ) {

				iba[ setters[ k ] ]( c, attribute[ getters[ k ] ]( c ) );

			}

		}

	}

	return res;

}

// returns a new, non-interleaved version of the provided attribute
function deinterleaveAttribute( attribute ) {

	const cons = attribute.data.array.constructor;
	const count = attribute.count;
	const itemSize = attribute.itemSize;
	const normalized = attribute.normalized;

	const array = new cons( count * itemSize );
	let newAttribute;
	if ( attribute.isInstancedInterleavedBufferAttribute ) {

		newAttribute = new InstancedBufferAttribute( array, itemSize, normalized, attribute.meshPerAttribute );

	} else {

		newAttribute = new BufferAttribute( array, itemSize, normalized );

	}

	for ( let i = 0; i < count; i ++ ) {

		newAttribute.setX( i, attribute.getX( i ) );

		if ( itemSize >= 2 ) {

			newAttribute.setY( i, attribute.getY( i ) );

		}

		if ( itemSize >= 3 ) {

			newAttribute.setZ( i, attribute.getZ( i ) );

		}

		if ( itemSize >= 4 ) {

			newAttribute.setW( i, attribute.getW( i ) );

		}

	}

	return newAttribute;

}

// deinterleaves all attributes on the geometry
function deinterleaveGeometry( geometry ) {

	const attributes = geometry.attributes;
	const morphTargets = geometry.morphTargets;
	const attrMap = new Map();

	for ( const key in attributes ) {

		const attr = attributes[ key ];
		if ( attr.isInterleavedBufferAttribute ) {

			if ( ! attrMap.has( attr ) ) {

				attrMap.set( attr, deinterleaveAttribute( attr ) );

			}

			attributes[ key ] = attrMap.get( attr );

		}

	}

	for ( const key in morphTargets ) {

		const attr = morphTargets[ key ];
		if ( attr.isInterleavedBufferAttribute ) {

			if ( ! attrMap.has( attr ) ) {

				attrMap.set( attr, deinterleaveAttribute( attr ) );

			}

			morphTargets[ key ] = attrMap.get( attr );

		}

	}

}

/**
 * @param {BufferGeometry} geometry
 * @return {number}
 */
function estimateBytesUsed( geometry ) {

	// Return the estimated memory used by this geometry in bytes
	// Calculate using itemSize, count, and BYTES_PER_ELEMENT to account
	// for InterleavedBufferAttributes.
	let mem = 0;
	for ( const name in geometry.attributes ) {

		const attr = geometry.getAttribute( name );
		mem += attr.count * attr.itemSize * attr.array.BYTES_PER_ELEMENT;

	}

	const indices = geometry.getIndex();
	mem += indices ? indices.count * indices.itemSize * indices.array.BYTES_PER_ELEMENT : 0;
	return mem;

}

/**
 * @param {BufferGeometry} geometry
 * @param {number} tolerance
 * @return {BufferGeometry}
 */
function mergeVertices( geometry, tolerance = 1e-4 ) {

	tolerance = Math.max( tolerance, Number.EPSILON );

	// Generate an index buffer if the geometry doesn't have one, or optimize it
	// if it's already available.
	const hashToIndex = {};
	const indices = geometry.getIndex();
	const positions = geometry.getAttribute( 'position' );
	const vertexCount = indices ? indices.count : positions.count;

	// next value for triangle indices
	let nextIndex = 0;

	// attributes and new attribute arrays
	const attributeNames = Object.keys( geometry.attributes );
	const tmpAttributes = {};
	const tmpMorphAttributes = {};
	const newIndices = [];
	const getters = [ 'getX', 'getY', 'getZ', 'getW' ];
	const setters = [ 'setX', 'setY', 'setZ', 'setW' ];

	// Initialize the arrays, allocating space conservatively. Extra
	// space will be trimmed in the last step.
	for ( let i = 0, l = attributeNames.length; i < l; i ++ ) {

		const name = attributeNames[ i ];
		const attr = geometry.attributes[ name ];

		tmpAttributes[ name ] = new BufferAttribute(
			new attr.array.constructor( attr.count * attr.itemSize ),
			attr.itemSize,
			attr.normalized
		);

		const morphAttr = geometry.morphAttributes[ name ];
		if ( morphAttr ) {

			tmpMorphAttributes[ name ] = new BufferAttribute(
				new morphAttr.array.constructor( morphAttr.count * morphAttr.itemSize ),
				morphAttr.itemSize,
				morphAttr.normalized
			);

		}

	}

	// convert the error tolerance to an amount of decimal places to truncate to
	const halfTolerance = tolerance * 0.5;
	const exponent = Math.log10( 1 / tolerance );
	const hashMultiplier = Math.pow( 10, exponent );
	const hashAdditive = halfTolerance * hashMultiplier;
	for ( let i = 0; i < vertexCount; i ++ ) {

		const index = indices ? indices.getX( i ) : i;

		// Generate a hash for the vertex attributes at the current index 'i'
		let hash = '';
		for ( let j = 0, l = attributeNames.length; j < l; j ++ ) {

			const name = attributeNames[ j ];
			const attribute = geometry.getAttribute( name );
			const itemSize = attribute.itemSize;

			for ( let k = 0; k < itemSize; k ++ ) {

				// double tilde truncates the decimal value
				hash += `${ ~ ~ ( attribute[ getters[ k ] ]( index ) * hashMultiplier + hashAdditive ) },`;

			}

		}

		// Add another reference to the vertex if it's already
		// used by another index
		if ( hash in hashToIndex ) {

			newIndices.push( hashToIndex[ hash ] );

		} else {

			// copy data to the new index in the temporary attributes
			for ( let j = 0, l = attributeNames.length; j < l; j ++ ) {

				const name = attributeNames[ j ];
				const attribute = geometry.getAttribute( name );
				const morphAttr = geometry.morphAttributes[ name ];
				const itemSize = attribute.itemSize;
				const newarray = tmpAttributes[ name ];
				const newMorphArrays = tmpMorphAttributes[ name ];

				for ( let k = 0; k < itemSize; k ++ ) {

					const getterFunc = getters[ k ];
					const setterFunc = setters[ k ];
					newarray[ setterFunc ]( nextIndex, attribute[ getterFunc ]( index ) );

					if ( morphAttr ) {

						for ( let m = 0, ml = morphAttr.length; m < ml; m ++ ) {

							newMorphArrays[ m ][ setterFunc ]( nextIndex, morphAttr[ m ][ getterFunc ]( index ) );

						}

					}

				}

			}

			hashToIndex[ hash ] = nextIndex;
			newIndices.push( nextIndex );
			nextIndex ++;

		}

	}

	// generate result BufferGeometry
	const result = geometry.clone();
	for ( const name in geometry.attributes ) {

		const tmpAttribute = tmpAttributes[ name ];

		result.setAttribute( name, new BufferAttribute(
			tmpAttribute.array.slice( 0, nextIndex * tmpAttribute.itemSize ),
			tmpAttribute.itemSize,
			tmpAttribute.normalized,
		) );

		if ( ! ( name in tmpMorphAttributes ) ) continue;

		for ( let j = 0; j < tmpMorphAttributes[ name ].length; j ++ ) {

			const tmpMorphAttribute = tmpMorphAttributes[ name ][ j ];

			result.morphAttributes[ name ][ j ] = new BufferAttribute(
				tmpMorphAttribute.array.slice( 0, nextIndex * tmpMorphAttribute.itemSize ),
				tmpMorphAttribute.itemSize,
				tmpMorphAttribute.normalized,
			);

		}

	}

	// indices

	result.setIndex( newIndices );

	return result;

}

/**
 * @param {BufferGeometry} geometry
 * @param {number} drawMode
 * @return {BufferGeometry}
 */
function toTrianglesDrawMode( geometry, drawMode ) {

	if ( drawMode === TrianglesDrawMode ) {

		console.warn( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Geometry already defined as triangles.' );
		return geometry;

	}

	if ( drawMode === TriangleFanDrawMode || drawMode === TriangleStripDrawMode ) {

		let index = geometry.getIndex();

		// generate index if not present

		if ( index === null ) {

			const indices = [];

			const position = geometry.getAttribute( 'position' );

			if ( position !== undefined ) {

				for ( let i = 0; i < position.count; i ++ ) {

					indices.push( i );

				}

				geometry.setIndex( indices );
				index = geometry.getIndex();

			} else {

				console.error( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Undefined position attribute. Processing not possible.' );
				return geometry;

			}

		}

		//

		const numberOfTriangles = index.count - 2;
		const newIndices = [];

		if ( drawMode === TriangleFanDrawMode ) {

			// gl.TRIANGLE_FAN

			for ( let i = 1; i <= numberOfTriangles; i ++ ) {

				newIndices.push( index.getX( 0 ) );
				newIndices.push( index.getX( i ) );
				newIndices.push( index.getX( i + 1 ) );

			}

		} else {

			// gl.TRIANGLE_STRIP

			for ( let i = 0; i < numberOfTriangles; i ++ ) {

				if ( i % 2 === 0 ) {

					newIndices.push( index.getX( i ) );
					newIndices.push( index.getX( i + 1 ) );
					newIndices.push( index.getX( i + 2 ) );

				} else {

					newIndices.push( index.getX( i + 2 ) );
					newIndices.push( index.getX( i + 1 ) );
					newIndices.push( index.getX( i ) );

				}

			}

		}

		if ( ( newIndices.length / 3 ) !== numberOfTriangles ) {

			console.error( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Unable to generate correct amount of triangles.' );

		}

		// build final geometry

		const newGeometry = geometry.clone();
		newGeometry.setIndex( newIndices );
		newGeometry.clearGroups();

		return newGeometry;

	} else {

		console.error( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Unknown draw mode:', drawMode );
		return geometry;

	}

}

/**
 * Calculates the morphed attributes of a morphed/skinned BufferGeometry.
 * Helpful for Raytracing or Decals.
 * @param {Mesh | Line | Points} object An instance of Mesh, Line or Points.
 * @return {Object} An Object with original position/normal attributes and morphed ones.
 */
function computeMorphedAttributes( object ) {

	const _vA = new Vector3();
	const _vB = new Vector3();
	const _vC = new Vector3();

	const _tempA = new Vector3();
	const _tempB = new Vector3();
	const _tempC = new Vector3();

	const _morphA = new Vector3();
	const _morphB = new Vector3();
	const _morphC = new Vector3();

	function _calculateMorphedAttributeData(
		object,
		attribute,
		morphAttribute,
		morphTargetsRelative,
		a,
		b,
		c,
		modifiedAttributeArray
	) {

		_vA.fromBufferAttribute( attribute, a );
		_vB.fromBufferAttribute( attribute, b );
		_vC.fromBufferAttribute( attribute, c );

		const morphInfluences = object.morphTargetInfluences;

		if ( morphAttribute && morphInfluences ) {

			_morphA.set( 0, 0, 0 );
			_morphB.set( 0, 0, 0 );
			_morphC.set( 0, 0, 0 );

			for ( let i = 0, il = morphAttribute.length; i < il; i ++ ) {

				const influence = morphInfluences[ i ];
				const morph = morphAttribute[ i ];

				if ( influence === 0 ) continue;

				_tempA.fromBufferAttribute( morph, a );
				_tempB.fromBufferAttribute( morph, b );
				_tempC.fromBufferAttribute( morph, c );

				if ( morphTargetsRelative ) {

					_morphA.addScaledVector( _tempA, influence );
					_morphB.addScaledVector( _tempB, influence );
					_morphC.addScaledVector( _tempC, influence );

				} else {

					_morphA.addScaledVector( _tempA.sub( _vA ), influence );
					_morphB.addScaledVector( _tempB.sub( _vB ), influence );
					_morphC.addScaledVector( _tempC.sub( _vC ), influence );

				}

			}

			_vA.add( _morphA );
			_vB.add( _morphB );
			_vC.add( _morphC );

		}

		if ( object.isSkinnedMesh ) {

			object.applyBoneTransform( a, _vA );
			object.applyBoneTransform( b, _vB );
			object.applyBoneTransform( c, _vC );

		}

		modifiedAttributeArray[ a * 3 + 0 ] = _vA.x;
		modifiedAttributeArray[ a * 3 + 1 ] = _vA.y;
		modifiedAttributeArray[ a * 3 + 2 ] = _vA.z;
		modifiedAttributeArray[ b * 3 + 0 ] = _vB.x;
		modifiedAttributeArray[ b * 3 + 1 ] = _vB.y;
		modifiedAttributeArray[ b * 3 + 2 ] = _vB.z;
		modifiedAttributeArray[ c * 3 + 0 ] = _vC.x;
		modifiedAttributeArray[ c * 3 + 1 ] = _vC.y;
		modifiedAttributeArray[ c * 3 + 2 ] = _vC.z;

	}

	const geometry = object.geometry;
	const material = object.material;

	let a, b, c;
	const index = geometry.index;
	const positionAttribute = geometry.attributes.position;
	const morphPosition = geometry.morphAttributes.position;
	const morphTargetsRelative = geometry.morphTargetsRelative;
	const normalAttribute = geometry.attributes.normal;
	const morphNormal = geometry.morphAttributes.position;

	const groups = geometry.groups;
	const drawRange = geometry.drawRange;
	let i, j, il, jl;
	let group;
	let start, end;

	const modifiedPosition = new Float32Array( positionAttribute.count * positionAttribute.itemSize );
	const modifiedNormal = new Float32Array( normalAttribute.count * normalAttribute.itemSize );

	if ( index !== null ) {

		// indexed buffer geometry

		if ( Array.isArray( material ) ) {

			for ( i = 0, il = groups.length; i < il; i ++ ) {

				group = groups[ i ];

				start = Math.max( group.start, drawRange.start );
				end = Math.min( ( group.start + group.count ), ( drawRange.start + drawRange.count ) );

				for ( j = start, jl = end; j < jl; j += 3 ) {

					a = index.getX( j );
					b = index.getX( j + 1 );
					c = index.getX( j + 2 );

					_calculateMorphedAttributeData(
						object,
						positionAttribute,
						morphPosition,
						morphTargetsRelative,
						a, b, c,
						modifiedPosition
					);

					_calculateMorphedAttributeData(
						object,
						normalAttribute,
						morphNormal,
						morphTargetsRelative,
						a, b, c,
						modifiedNormal
					);

				}

			}

		} else {

			start = Math.max( 0, drawRange.start );
			end = Math.min( index.count, ( drawRange.start + drawRange.count ) );

			for ( i = start, il = end; i < il; i += 3 ) {

				a = index.getX( i );
				b = index.getX( i + 1 );
				c = index.getX( i + 2 );

				_calculateMorphedAttributeData(
					object,
					positionAttribute,
					morphPosition,
					morphTargetsRelative,
					a, b, c,
					modifiedPosition
				);

				_calculateMorphedAttributeData(
					object,
					normalAttribute,
					morphNormal,
					morphTargetsRelative,
					a, b, c,
					modifiedNormal
				);

			}

		}

	} else {

		// non-indexed buffer geometry

		if ( Array.isArray( material ) ) {

			for ( i = 0, il = groups.length; i < il; i ++ ) {

				group = groups[ i ];

				start = Math.max( group.start, drawRange.start );
				end = Math.min( ( group.start + group.count ), ( drawRange.start + drawRange.count ) );

				for ( j = start, jl = end; j < jl; j += 3 ) {

					a = j;
					b = j + 1;
					c = j + 2;

					_calculateMorphedAttributeData(
						object,
						positionAttribute,
						morphPosition,
						morphTargetsRelative,
						a, b, c,
						modifiedPosition
					);

					_calculateMorphedAttributeData(
						object,
						normalAttribute,
						morphNormal,
						morphTargetsRelative,
						a, b, c,
						modifiedNormal
					);

				}

			}

		} else {

			start = Math.max( 0, drawRange.start );
			end = Math.min( positionAttribute.count, ( drawRange.start + drawRange.count ) );

			for ( i = start, il = end; i < il; i += 3 ) {

				a = i;
				b = i + 1;
				c = i + 2;

				_calculateMorphedAttributeData(
					object,
					positionAttribute,
					morphPosition,
					morphTargetsRelative,
					a, b, c,
					modifiedPosition
				);

				_calculateMorphedAttributeData(
					object,
					normalAttribute,
					morphNormal,
					morphTargetsRelative,
					a, b, c,
					modifiedNormal
				);

			}

		}

	}

	const morphedPositionAttribute = new Float32BufferAttribute( modifiedPosition, 3 );
	const morphedNormalAttribute = new Float32BufferAttribute( modifiedNormal, 3 );

	return {

		positionAttribute: positionAttribute,
		normalAttribute: normalAttribute,
		morphedPositionAttribute: morphedPositionAttribute,
		morphedNormalAttribute: morphedNormalAttribute

	};

}

function mergeGroups( geometry ) {

	if ( geometry.groups.length === 0 ) {

		console.warn( 'THREE.BufferGeometryUtils.mergeGroups(): No groups are defined. Nothing to merge.' );
		return geometry;

	}

	let groups = geometry.groups;

	// sort groups by material index

	groups = groups.sort( ( a, b ) => {

		if ( a.materialIndex !== b.materialIndex ) return a.materialIndex - b.materialIndex;

		return a.start - b.start;

	} );

	// create index for non-indexed geometries

	if ( geometry.getIndex() === null ) {

		const positionAttribute = geometry.getAttribute( 'position' );
		const indices = [];

		for ( let i = 0; i < positionAttribute.count; i += 3 ) {

			indices.push( i, i + 1, i + 2 );

		}

		geometry.setIndex( indices );

	}

	// sort index

	const index = geometry.getIndex();

	const newIndices = [];

	for ( let i = 0; i < groups.length; i ++ ) {

		const group = groups[ i ];

		const groupStart = group.start;
		const groupLength = groupStart + group.count;

		for ( let j = groupStart; j < groupLength; j ++ ) {

			newIndices.push( index.getX( j ) );

		}

	}

	geometry.dispose(); // Required to force buffer recreation
	geometry.setIndex( newIndices );

	// update groups indices

	let start = 0;

	for ( let i = 0; i < groups.length; i ++ ) {

		const group = groups[ i ];

		group.start = start;
		start += group.count;

	}

	// merge groups

	let currentGroup = groups[ 0 ];

	geometry.groups = [ currentGroup ];

	for ( let i = 1; i < groups.length; i ++ ) {

		const group = groups[ i ];

		if ( currentGroup.materialIndex === group.materialIndex ) {

			currentGroup.count += group.count;

		} else {

			currentGroup = group;
			geometry.groups.push( currentGroup );

		}

	}

	return geometry;

}


/**
 * Modifies the supplied geometry if it is non-indexed, otherwise creates a new,
 * non-indexed geometry. Returns the geometry with smooth normals everywhere except
 * faces that meet at an angle greater than the crease angle.
 *
 * @param {BufferGeometry} geometry
 * @param {number} [creaseAngle]
 * @return {BufferGeometry}
 */
function toCreasedNormals( geometry, creaseAngle = Math.PI / 3 /* 60 degrees */ ) {

	const creaseDot = Math.cos( creaseAngle );
	const hashMultiplier = ( 1 + 1e-10 ) * 1e2;

	// reusable vectors
	const verts = [ new Vector3(), new Vector3(), new Vector3() ];
	const tempVec1 = new Vector3();
	const tempVec2 = new Vector3();
	const tempNorm = new Vector3();
	const tempNorm2 = new Vector3();

	// hashes a vector
	function hashVertex( v ) {

		const x = ~ ~ ( v.x * hashMultiplier );
		const y = ~ ~ ( v.y * hashMultiplier );
		const z = ~ ~ ( v.z * hashMultiplier );
		return `${x},${y},${z}`;

	}

	// BufferGeometry.toNonIndexed() warns if the geometry is non-indexed
	// and returns the original geometry
	const resultGeometry = geometry.index ? geometry.toNonIndexed() : geometry;
	const posAttr = resultGeometry.attributes.position;
	const vertexMap = {};

	// find all the normals shared by commonly located vertices
	for ( let i = 0, l = posAttr.count / 3; i < l; i ++ ) {

		const i3 = 3 * i;
		const a = verts[ 0 ].fromBufferAttribute( posAttr, i3 + 0 );
		const b = verts[ 1 ].fromBufferAttribute( posAttr, i3 + 1 );
		const c = verts[ 2 ].fromBufferAttribute( posAttr, i3 + 2 );

		tempVec1.subVectors( c, b );
		tempVec2.subVectors( a, b );

		// add the normal to the map for all vertices
		const normal = new Vector3().crossVectors( tempVec1, tempVec2 ).normalize();
		for ( let n = 0; n < 3; n ++ ) {

			const vert = verts[ n ];
			const hash = hashVertex( vert );
			if ( ! ( hash in vertexMap ) ) {

				vertexMap[ hash ] = [];

			}

			vertexMap[ hash ].push( normal );

		}

	}

	// average normals from all vertices that share a common location if they are within the
	// provided crease threshold
	const normalArray = new Float32Array( posAttr.count * 3 );
	const normAttr = new BufferAttribute( normalArray, 3, false );
	for ( let i = 0, l = posAttr.count / 3; i < l; i ++ ) {

		// get the face normal for this vertex
		const i3 = 3 * i;
		const a = verts[ 0 ].fromBufferAttribute( posAttr, i3 + 0 );
		const b = verts[ 1 ].fromBufferAttribute( posAttr, i3 + 1 );
		const c = verts[ 2 ].fromBufferAttribute( posAttr, i3 + 2 );

		tempVec1.subVectors( c, b );
		tempVec2.subVectors( a, b );

		tempNorm.crossVectors( tempVec1, tempVec2 ).normalize();

		// average all normals that meet the threshold and set the normal value
		for ( let n = 0; n < 3; n ++ ) {

			const vert = verts[ n ];
			const hash = hashVertex( vert );
			const otherNormals = vertexMap[ hash ];
			tempNorm2.set( 0, 0, 0 );

			for ( let k = 0, lk = otherNormals.length; k < lk; k ++ ) {

				const otherNorm = otherNormals[ k ];
				if ( tempNorm.dot( otherNorm ) > creaseDot ) {

					tempNorm2.add( otherNorm );

				}

			}

			tempNorm2.normalize();
			normAttr.setXYZ( i3 + n, tempNorm2.x, tempNorm2.y, tempNorm2.z );

		}

	}

	resultGeometry.setAttribute( 'normal', normAttr );
	return resultGeometry;

}

function mergeBufferGeometries( geometries, useGroups = false ) {

	console.warn( 'THREE.BufferGeometryUtils: mergeBufferGeometries() has been renamed to mergeGeometries().' ); // @deprecated, r151
	return mergeGeometries( geometries, useGroups );

}

function mergeBufferAttributes( attributes ) {

	console.warn( 'THREE.BufferGeometryUtils: mergeBufferAttributes() has been renamed to mergeAttributes().' ); // @deprecated, r151
	return mergeAttributes( attributes );

}

/* ---- GLTFLoader（內嵌）---- */
class GLTFLoader extends Loader {

	constructor( manager ) {

		super( manager );

		this.dracoLoader = null;
		this.ktx2Loader = null;
		this.meshoptDecoder = null;

		this.pluginCallbacks = [];

		this.register( function ( parser ) {

			return new GLTFMaterialsClearcoatExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFTextureBasisUExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFTextureWebPExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFTextureAVIFExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsSheenExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsTransmissionExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsVolumeExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsIorExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsEmissiveStrengthExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsSpecularExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsIridescenceExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsAnisotropyExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMaterialsBumpExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFLightsExtension( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMeshoptCompression( parser );

		} );

		this.register( function ( parser ) {

			return new GLTFMeshGpuInstancing( parser );

		} );

	}

	load( url, onLoad, onProgress, onError ) {

		const scope = this;

		let resourcePath;

		if ( this.resourcePath !== '' ) {

			resourcePath = this.resourcePath;

		} else if ( this.path !== '' ) {

			// If a base path is set, resources will be relative paths from that plus the relative path of the gltf file
			// Example  path = 'https://my-cnd-server.com/', url = 'assets/models/model.gltf'
			// resourcePath = 'https://my-cnd-server.com/assets/models/'
			// referenced resource 'model.bin' will be loaded from 'https://my-cnd-server.com/assets/models/model.bin'
			// referenced resource '../textures/texture.png' will be loaded from 'https://my-cnd-server.com/assets/textures/texture.png'
			const relativeUrl = LoaderUtils.extractUrlBase( url );
			resourcePath = LoaderUtils.resolveURL( relativeUrl, this.path );

		} else {

			resourcePath = LoaderUtils.extractUrlBase( url );

		}

		// Tells the LoadingManager to track an extra item, which resolves after
		// the model is fully loaded. This means the count of items loaded will
		// be incorrect, but ensures manager.onLoad() does not fire early.
		this.manager.itemStart( url );

		const _onError = function ( e ) {

			if ( onError ) {

				onError( e );

			} else {

				console.error( e );

			}

			scope.manager.itemError( url );
			scope.manager.itemEnd( url );

		};

		const loader = new FileLoader( this.manager );

		loader.setPath( this.path );
		loader.setResponseType( 'arraybuffer' );
		loader.setRequestHeader( this.requestHeader );
		loader.setWithCredentials( this.withCredentials );

		loader.load( url, function ( data ) {

			try {

				scope.parse( data, resourcePath, function ( gltf ) {

					onLoad( gltf );

					scope.manager.itemEnd( url );

				}, _onError );

			} catch ( e ) {

				_onError( e );

			}

		}, onProgress, _onError );

	}

	setDRACOLoader( dracoLoader ) {

		this.dracoLoader = dracoLoader;
		return this;

	}

	setDDSLoader() {

		throw new Error(

			'THREE.GLTFLoader: "MSFT_texture_dds" no longer supported. Please update to "KHR_texture_basisu".'

		);

	}

	setKTX2Loader( ktx2Loader ) {

		this.ktx2Loader = ktx2Loader;
		return this;

	}

	setMeshoptDecoder( meshoptDecoder ) {

		this.meshoptDecoder = meshoptDecoder;
		return this;

	}

	register( callback ) {

		if ( this.pluginCallbacks.indexOf( callback ) === - 1 ) {

			this.pluginCallbacks.push( callback );

		}

		return this;

	}

	unregister( callback ) {

		if ( this.pluginCallbacks.indexOf( callback ) !== - 1 ) {

			this.pluginCallbacks.splice( this.pluginCallbacks.indexOf( callback ), 1 );

		}

		return this;

	}

	parse( data, path, onLoad, onError ) {

		let json;
		const extensions = {};
		const plugins = {};
		const textDecoder = new TextDecoder();

		if ( typeof data === 'string' ) {

			json = JSON.parse( data );

		} else if ( data instanceof ArrayBuffer ) {

			const magic = textDecoder.decode( new Uint8Array( data, 0, 4 ) );

			if ( magic === BINARY_EXTENSION_HEADER_MAGIC ) {

				try {

					extensions[ EXTENSIONS.KHR_BINARY_GLTF ] = new GLTFBinaryExtension( data );

				} catch ( error ) {

					if ( onError ) onError( error );
					return;

				}

				json = JSON.parse( extensions[ EXTENSIONS.KHR_BINARY_GLTF ].content );

			} else {

				json = JSON.parse( textDecoder.decode( data ) );

			}

		} else {

			json = data;

		}

		if ( json.asset === undefined || json.asset.version[ 0 ] < 2 ) {

			if ( onError ) onError( new Error( 'THREE.GLTFLoader: Unsupported asset. glTF versions >=2.0 are supported.' ) );
			return;

		}

		const parser = new GLTFParser( json, {

			path: path || this.resourcePath || '',
			crossOrigin: this.crossOrigin,
			requestHeader: this.requestHeader,
			manager: this.manager,
			ktx2Loader: this.ktx2Loader,
			meshoptDecoder: this.meshoptDecoder

		} );

		parser.fileLoader.setRequestHeader( this.requestHeader );

		for ( let i = 0; i < this.pluginCallbacks.length; i ++ ) {

			const plugin = this.pluginCallbacks[ i ]( parser );

			if ( ! plugin.name ) console.error( 'THREE.GLTFLoader: Invalid plugin found: missing name' );

			plugins[ plugin.name ] = plugin;

			// Workaround to avoid determining as unknown extension
			// in addUnknownExtensionsToUserData().
			// Remove this workaround if we move all the existing
			// extension handlers to plugin system
			extensions[ plugin.name ] = true;

		}

		if ( json.extensionsUsed ) {

			for ( let i = 0; i < json.extensionsUsed.length; ++ i ) {

				const extensionName = json.extensionsUsed[ i ];
				const extensionsRequired = json.extensionsRequired || [];

				switch ( extensionName ) {

					case EXTENSIONS.KHR_MATERIALS_UNLIT:
						extensions[ extensionName ] = new GLTFMaterialsUnlitExtension();
						break;

					case EXTENSIONS.KHR_DRACO_MESH_COMPRESSION:
						extensions[ extensionName ] = new GLTFDracoMeshCompressionExtension( json, this.dracoLoader );
						break;

					case EXTENSIONS.KHR_TEXTURE_TRANSFORM:
						extensions[ extensionName ] = new GLTFTextureTransformExtension();
						break;

					case EXTENSIONS.KHR_MESH_QUANTIZATION:
						extensions[ extensionName ] = new GLTFMeshQuantizationExtension();
						break;

					default:

						if ( extensionsRequired.indexOf( extensionName ) >= 0 && plugins[ extensionName ] === undefined ) {

							console.warn( 'THREE.GLTFLoader: Unknown extension "' + extensionName + '".' );

						}

				}

			}

		}

		parser.setExtensions( extensions );
		parser.setPlugins( plugins );
		parser.parse( onLoad, onError );

	}

	parseAsync( data, path ) {

		const scope = this;

		return new Promise( function ( resolve, reject ) {

			scope.parse( data, path, resolve, reject );

		} );

	}

}

/* GLTFREGISTRY */

function GLTFRegistry() {

	let objects = {};

	return	{

		get: function ( key ) {

			return objects[ key ];

		},

		add: function ( key, object ) {

			objects[ key ] = object;

		},

		remove: function ( key ) {

			delete objects[ key ];

		},

		removeAll: function () {

			objects = {};

		}

	};

}

/*********************************/
/********** EXTENSIONS ***********/
/*********************************/

const EXTENSIONS = {
	KHR_BINARY_GLTF: 'KHR_binary_glTF',
	KHR_DRACO_MESH_COMPRESSION: 'KHR_draco_mesh_compression',
	KHR_LIGHTS_PUNCTUAL: 'KHR_lights_punctual',
	KHR_MATERIALS_CLEARCOAT: 'KHR_materials_clearcoat',
	KHR_MATERIALS_IOR: 'KHR_materials_ior',
	KHR_MATERIALS_SHEEN: 'KHR_materials_sheen',
	KHR_MATERIALS_SPECULAR: 'KHR_materials_specular',
	KHR_MATERIALS_TRANSMISSION: 'KHR_materials_transmission',
	KHR_MATERIALS_IRIDESCENCE: 'KHR_materials_iridescence',
	KHR_MATERIALS_ANISOTROPY: 'KHR_materials_anisotropy',
	KHR_MATERIALS_UNLIT: 'KHR_materials_unlit',
	KHR_MATERIALS_VOLUME: 'KHR_materials_volume',
	KHR_TEXTURE_BASISU: 'KHR_texture_basisu',
	KHR_TEXTURE_TRANSFORM: 'KHR_texture_transform',
	KHR_MESH_QUANTIZATION: 'KHR_mesh_quantization',
	KHR_MATERIALS_EMISSIVE_STRENGTH: 'KHR_materials_emissive_strength',
	EXT_MATERIALS_BUMP: 'EXT_materials_bump',
	EXT_TEXTURE_WEBP: 'EXT_texture_webp',
	EXT_TEXTURE_AVIF: 'EXT_texture_avif',
	EXT_MESHOPT_COMPRESSION: 'EXT_meshopt_compression',
	EXT_MESH_GPU_INSTANCING: 'EXT_mesh_gpu_instancing'
};

/**
 * Punctual Lights Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_lights_punctual
 */
class GLTFLightsExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_LIGHTS_PUNCTUAL;

		// Object3D instance caches
		this.cache = { refs: {}, uses: {} };

	}

	_markDefs() {

		const parser = this.parser;
		const nodeDefs = this.parser.json.nodes || [];

		for ( let nodeIndex = 0, nodeLength = nodeDefs.length; nodeIndex < nodeLength; nodeIndex ++ ) {

			const nodeDef = nodeDefs[ nodeIndex ];

			if ( nodeDef.extensions
					&& nodeDef.extensions[ this.name ]
					&& nodeDef.extensions[ this.name ].light !== undefined ) {

				parser._addNodeRef( this.cache, nodeDef.extensions[ this.name ].light );

			}

		}

	}

	_loadLight( lightIndex ) {

		const parser = this.parser;
		const cacheKey = 'light:' + lightIndex;
		let dependency = parser.cache.get( cacheKey );

		if ( dependency ) return dependency;

		const json = parser.json;
		const extensions = ( json.extensions && json.extensions[ this.name ] ) || {};
		const lightDefs = extensions.lights || [];
		const lightDef = lightDefs[ lightIndex ];
		let lightNode;

		const color = new Color( 0xffffff );

		if ( lightDef.color !== undefined ) color.setRGB( lightDef.color[ 0 ], lightDef.color[ 1 ], lightDef.color[ 2 ], LinearSRGBColorSpace );

		const range = lightDef.range !== undefined ? lightDef.range : 0;

		switch ( lightDef.type ) {

			case 'directional':
				lightNode = new DirectionalLight( color );
				lightNode.target.position.set( 0, 0, - 1 );
				lightNode.add( lightNode.target );
				break;

			case 'point':
				lightNode = new PointLight( color );
				lightNode.distance = range;
				break;

			case 'spot':
				lightNode = new SpotLight( color );
				lightNode.distance = range;
				// Handle spotlight properties.
				lightDef.spot = lightDef.spot || {};
				lightDef.spot.innerConeAngle = lightDef.spot.innerConeAngle !== undefined ? lightDef.spot.innerConeAngle : 0;
				lightDef.spot.outerConeAngle = lightDef.spot.outerConeAngle !== undefined ? lightDef.spot.outerConeAngle : Math.PI / 4.0;
				lightNode.angle = lightDef.spot.outerConeAngle;
				lightNode.penumbra = 1.0 - lightDef.spot.innerConeAngle / lightDef.spot.outerConeAngle;
				lightNode.target.position.set( 0, 0, - 1 );
				lightNode.add( lightNode.target );
				break;

			default:
				throw new Error( 'THREE.GLTFLoader: Unexpected light type: ' + lightDef.type );

		}

		// Some lights (e.g. spot) default to a position other than the origin. Reset the position
		// here, because node-level parsing will only override position if explicitly specified.
		lightNode.position.set( 0, 0, 0 );

		lightNode.decay = 2;

		assignExtrasToUserData( lightNode, lightDef );

		if ( lightDef.intensity !== undefined ) lightNode.intensity = lightDef.intensity;

		lightNode.name = parser.createUniqueName( lightDef.name || ( 'light_' + lightIndex ) );

		dependency = Promise.resolve( lightNode );

		parser.cache.add( cacheKey, dependency );

		return dependency;

	}

	getDependency( type, index ) {

		if ( type !== 'light' ) return;

		return this._loadLight( index );

	}

	createNodeAttachment( nodeIndex ) {

		const self = this;
		const parser = this.parser;
		const json = parser.json;
		const nodeDef = json.nodes[ nodeIndex ];
		const lightDef = ( nodeDef.extensions && nodeDef.extensions[ this.name ] ) || {};
		const lightIndex = lightDef.light;

		if ( lightIndex === undefined ) return null;

		return this._loadLight( lightIndex ).then( function ( light ) {

			return parser._getNodeRef( self.cache, lightIndex, light );

		} );

	}

}

/**
 * Unlit Materials Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_unlit
 */
class GLTFMaterialsUnlitExtension {

	constructor() {

		this.name = EXTENSIONS.KHR_MATERIALS_UNLIT;

	}

	getMaterialType() {

		return MeshBasicMaterial;

	}

	extendParams( materialParams, materialDef, parser ) {

		const pending = [];

		materialParams.color = new Color( 1.0, 1.0, 1.0 );
		materialParams.opacity = 1.0;

		const metallicRoughness = materialDef.pbrMetallicRoughness;

		if ( metallicRoughness ) {

			if ( Array.isArray( metallicRoughness.baseColorFactor ) ) {

				const array = metallicRoughness.baseColorFactor;

				materialParams.color.setRGB( array[ 0 ], array[ 1 ], array[ 2 ], LinearSRGBColorSpace );
				materialParams.opacity = array[ 3 ];

			}

			if ( metallicRoughness.baseColorTexture !== undefined ) {

				pending.push( parser.assignTexture( materialParams, 'map', metallicRoughness.baseColorTexture, SRGBColorSpace ) );

			}

		}

		return Promise.all( pending );

	}

}

/**
 * Materials Emissive Strength Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/blob/5768b3ce0ef32bc39cdf1bef10b948586635ead3/extensions/2.0/Khronos/KHR_materials_emissive_strength/README.md
 */
class GLTFMaterialsEmissiveStrengthExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_EMISSIVE_STRENGTH;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const emissiveStrength = materialDef.extensions[ this.name ].emissiveStrength;

		if ( emissiveStrength !== undefined ) {

			materialParams.emissiveIntensity = emissiveStrength;

		}

		return Promise.resolve();

	}

}

/**
 * Clearcoat Materials Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_clearcoat
 */
class GLTFMaterialsClearcoatExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_CLEARCOAT;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		const extension = materialDef.extensions[ this.name ];

		if ( extension.clearcoatFactor !== undefined ) {

			materialParams.clearcoat = extension.clearcoatFactor;

		}

		if ( extension.clearcoatTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'clearcoatMap', extension.clearcoatTexture ) );

		}

		if ( extension.clearcoatRoughnessFactor !== undefined ) {

			materialParams.clearcoatRoughness = extension.clearcoatRoughnessFactor;

		}

		if ( extension.clearcoatRoughnessTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'clearcoatRoughnessMap', extension.clearcoatRoughnessTexture ) );

		}

		if ( extension.clearcoatNormalTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'clearcoatNormalMap', extension.clearcoatNormalTexture ) );

			if ( extension.clearcoatNormalTexture.scale !== undefined ) {

				const scale = extension.clearcoatNormalTexture.scale;

				materialParams.clearcoatNormalScale = new Vector2( scale, scale );

			}

		}

		return Promise.all( pending );

	}

}

/**
 * Iridescence Materials Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_iridescence
 */
class GLTFMaterialsIridescenceExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_IRIDESCENCE;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		const extension = materialDef.extensions[ this.name ];

		if ( extension.iridescenceFactor !== undefined ) {

			materialParams.iridescence = extension.iridescenceFactor;

		}

		if ( extension.iridescenceTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'iridescenceMap', extension.iridescenceTexture ) );

		}

		if ( extension.iridescenceIor !== undefined ) {

			materialParams.iridescenceIOR = extension.iridescenceIor;

		}

		if ( materialParams.iridescenceThicknessRange === undefined ) {

			materialParams.iridescenceThicknessRange = [ 100, 400 ];

		}

		if ( extension.iridescenceThicknessMinimum !== undefined ) {

			materialParams.iridescenceThicknessRange[ 0 ] = extension.iridescenceThicknessMinimum;

		}

		if ( extension.iridescenceThicknessMaximum !== undefined ) {

			materialParams.iridescenceThicknessRange[ 1 ] = extension.iridescenceThicknessMaximum;

		}

		if ( extension.iridescenceThicknessTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'iridescenceThicknessMap', extension.iridescenceThicknessTexture ) );

		}

		return Promise.all( pending );

	}

}

/**
 * Sheen Materials Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_sheen
 */
class GLTFMaterialsSheenExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_SHEEN;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		materialParams.sheenColor = new Color( 0, 0, 0 );
		materialParams.sheenRoughness = 0;
		materialParams.sheen = 1;

		const extension = materialDef.extensions[ this.name ];

		if ( extension.sheenColorFactor !== undefined ) {

			const colorFactor = extension.sheenColorFactor;
			materialParams.sheenColor.setRGB( colorFactor[ 0 ], colorFactor[ 1 ], colorFactor[ 2 ], LinearSRGBColorSpace );

		}

		if ( extension.sheenRoughnessFactor !== undefined ) {

			materialParams.sheenRoughness = extension.sheenRoughnessFactor;

		}

		if ( extension.sheenColorTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'sheenColorMap', extension.sheenColorTexture, SRGBColorSpace ) );

		}

		if ( extension.sheenRoughnessTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'sheenRoughnessMap', extension.sheenRoughnessTexture ) );

		}

		return Promise.all( pending );

	}

}

/**
 * Transmission Materials Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_transmission
 * Draft: https://github.com/KhronosGroup/glTF/pull/1698
 */
class GLTFMaterialsTransmissionExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_TRANSMISSION;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		const extension = materialDef.extensions[ this.name ];

		if ( extension.transmissionFactor !== undefined ) {

			materialParams.transmission = extension.transmissionFactor;

		}

		if ( extension.transmissionTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'transmissionMap', extension.transmissionTexture ) );

		}

		return Promise.all( pending );

	}

}

/**
 * Materials Volume Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_volume
 */
class GLTFMaterialsVolumeExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_VOLUME;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		const extension = materialDef.extensions[ this.name ];

		materialParams.thickness = extension.thicknessFactor !== undefined ? extension.thicknessFactor : 0;

		if ( extension.thicknessTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'thicknessMap', extension.thicknessTexture ) );

		}

		materialParams.attenuationDistance = extension.attenuationDistance || Infinity;

		const colorArray = extension.attenuationColor || [ 1, 1, 1 ];
		materialParams.attenuationColor = new Color().setRGB( colorArray[ 0 ], colorArray[ 1 ], colorArray[ 2 ], LinearSRGBColorSpace );

		return Promise.all( pending );

	}

}

/**
 * Materials ior Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_ior
 */
class GLTFMaterialsIorExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_IOR;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const extension = materialDef.extensions[ this.name ];

		materialParams.ior = extension.ior !== undefined ? extension.ior : 1.5;

		return Promise.resolve();

	}

}

/**
 * Materials specular Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_specular
 */
class GLTFMaterialsSpecularExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_SPECULAR;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		const extension = materialDef.extensions[ this.name ];

		materialParams.specularIntensity = extension.specularFactor !== undefined ? extension.specularFactor : 1.0;

		if ( extension.specularTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'specularIntensityMap', extension.specularTexture ) );

		}

		const colorArray = extension.specularColorFactor || [ 1, 1, 1 ];
		materialParams.specularColor = new Color().setRGB( colorArray[ 0 ], colorArray[ 1 ], colorArray[ 2 ], LinearSRGBColorSpace );

		if ( extension.specularColorTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'specularColorMap', extension.specularColorTexture, SRGBColorSpace ) );

		}

		return Promise.all( pending );

	}

}


/**
 * Materials bump Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/EXT_materials_bump
 */
class GLTFMaterialsBumpExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.EXT_MATERIALS_BUMP;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		const extension = materialDef.extensions[ this.name ];

		materialParams.bumpScale = extension.bumpFactor !== undefined ? extension.bumpFactor : 1.0;

		if ( extension.bumpTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'bumpMap', extension.bumpTexture ) );

		}

		return Promise.all( pending );

	}

}

/**
 * Materials anisotropy Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_materials_anisotropy
 */
class GLTFMaterialsAnisotropyExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_MATERIALS_ANISOTROPY;

	}

	getMaterialType( materialIndex ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) return null;

		return MeshPhysicalMaterial;

	}

	extendMaterialParams( materialIndex, materialParams ) {

		const parser = this.parser;
		const materialDef = parser.json.materials[ materialIndex ];

		if ( ! materialDef.extensions || ! materialDef.extensions[ this.name ] ) {

			return Promise.resolve();

		}

		const pending = [];

		const extension = materialDef.extensions[ this.name ];

		if ( extension.anisotropyStrength !== undefined ) {

			materialParams.anisotropy = extension.anisotropyStrength;

		}

		if ( extension.anisotropyRotation !== undefined ) {

			materialParams.anisotropyRotation = extension.anisotropyRotation;

		}

		if ( extension.anisotropyTexture !== undefined ) {

			pending.push( parser.assignTexture( materialParams, 'anisotropyMap', extension.anisotropyTexture ) );

		}

		return Promise.all( pending );

	}

}

/**
 * BasisU Texture Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_texture_basisu
 */
class GLTFTextureBasisUExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.KHR_TEXTURE_BASISU;

	}

	loadTexture( textureIndex ) {

		const parser = this.parser;
		const json = parser.json;

		const textureDef = json.textures[ textureIndex ];

		if ( ! textureDef.extensions || ! textureDef.extensions[ this.name ] ) {

			return null;

		}

		const extension = textureDef.extensions[ this.name ];
		const loader = parser.options.ktx2Loader;

		if ( ! loader ) {

			if ( json.extensionsRequired && json.extensionsRequired.indexOf( this.name ) >= 0 ) {

				throw new Error( 'THREE.GLTFLoader: setKTX2Loader must be called before loading KTX2 textures' );

			} else {

				// Assumes that the extension is optional and that a fallback texture is present
				return null;

			}

		}

		return parser.loadTextureImage( textureIndex, extension.source, loader );

	}

}

/**
 * WebP Texture Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Vendor/EXT_texture_webp
 */
class GLTFTextureWebPExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.EXT_TEXTURE_WEBP;
		this.isSupported = null;

	}

	loadTexture( textureIndex ) {

		const name = this.name;
		const parser = this.parser;
		const json = parser.json;

		const textureDef = json.textures[ textureIndex ];

		if ( ! textureDef.extensions || ! textureDef.extensions[ name ] ) {

			return null;

		}

		const extension = textureDef.extensions[ name ];
		const source = json.images[ extension.source ];

		let loader = parser.textureLoader;
		if ( source.uri ) {

			const handler = parser.options.manager.getHandler( source.uri );
			if ( handler !== null ) loader = handler;

		}

		return this.detectSupport().then( function ( isSupported ) {

			if ( isSupported ) return parser.loadTextureImage( textureIndex, extension.source, loader );

			if ( json.extensionsRequired && json.extensionsRequired.indexOf( name ) >= 0 ) {

				throw new Error( 'THREE.GLTFLoader: WebP required by asset but unsupported.' );

			}

			// Fall back to PNG or JPEG.
			return parser.loadTexture( textureIndex );

		} );

	}

	detectSupport() {

		if ( ! this.isSupported ) {

			this.isSupported = new Promise( function ( resolve ) {

				const image = new Image();

				// Lossy test image. Support for lossy images doesn't guarantee support for all
				// WebP images, unfortunately.
				image.src = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';

				image.onload = image.onerror = function () {

					resolve( image.height === 1 );

				};

			} );

		}

		return this.isSupported;

	}

}

/**
 * AVIF Texture Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Vendor/EXT_texture_avif
 */
class GLTFTextureAVIFExtension {

	constructor( parser ) {

		this.parser = parser;
		this.name = EXTENSIONS.EXT_TEXTURE_AVIF;
		this.isSupported = null;

	}

	loadTexture( textureIndex ) {

		const name = this.name;
		const parser = this.parser;
		const json = parser.json;

		const textureDef = json.textures[ textureIndex ];

		if ( ! textureDef.extensions || ! textureDef.extensions[ name ] ) {

			return null;

		}

		const extension = textureDef.extensions[ name ];
		const source = json.images[ extension.source ];

		let loader = parser.textureLoader;
		if ( source.uri ) {

			const handler = parser.options.manager.getHandler( source.uri );
			if ( handler !== null ) loader = handler;

		}

		return this.detectSupport().then( function ( isSupported ) {

			if ( isSupported ) return parser.loadTextureImage( textureIndex, extension.source, loader );

			if ( json.extensionsRequired && json.extensionsRequired.indexOf( name ) >= 0 ) {

				throw new Error( 'THREE.GLTFLoader: AVIF required by asset but unsupported.' );

			}

			// Fall back to PNG or JPEG.
			return parser.loadTexture( textureIndex );

		} );

	}

	detectSupport() {

		if ( ! this.isSupported ) {

			this.isSupported = new Promise( function ( resolve ) {

				const image = new Image();

				// Lossy test image.
				image.src = 'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADybWV0YQAAAAAAAAAoaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAGxpYmF2aWYAAAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABGgAAABcAAAAoaWluZgAAAAAAAQAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAamlwcnAAAABLaXBjbwAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQAMAAAAABNjb2xybmNseAACAAIABoAAAAAXaXBtYQAAAAAAAAABAAEEAQKDBAAAAB9tZGF0EgAKCBgABogQEDQgMgkQAAAAB8dSLfI=';
				image.onload = image.onerror = function () {

					resolve( image.height === 1 );

				};

			} );

		}

		return this.isSupported;

	}

}

/**
 * meshopt BufferView Compression Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Vendor/EXT_meshopt_compression
 */
class GLTFMeshoptCompression {

	constructor( parser ) {

		this.name = EXTENSIONS.EXT_MESHOPT_COMPRESSION;
		this.parser = parser;

	}

	loadBufferView( index ) {

		const json = this.parser.json;
		const bufferView = json.bufferViews[ index ];

		if ( bufferView.extensions && bufferView.extensions[ this.name ] ) {

			const extensionDef = bufferView.extensions[ this.name ];

			const buffer = this.parser.getDependency( 'buffer', extensionDef.buffer );
			const decoder = this.parser.options.meshoptDecoder;

			if ( ! decoder || ! decoder.supported ) {

				if ( json.extensionsRequired && json.extensionsRequired.indexOf( this.name ) >= 0 ) {

					throw new Error( 'THREE.GLTFLoader: setMeshoptDecoder must be called before loading compressed files' );

				} else {

					// Assumes that the extension is optional and that fallback buffer data is present
					return null;

				}

			}

			return buffer.then( function ( res ) {

				const byteOffset = extensionDef.byteOffset || 0;
				const byteLength = extensionDef.byteLength || 0;

				const count = extensionDef.count;
				const stride = extensionDef.byteStride;

				const source = new Uint8Array( res, byteOffset, byteLength );

				if ( decoder.decodeGltfBufferAsync ) {

					return decoder.decodeGltfBufferAsync( count, stride, source, extensionDef.mode, extensionDef.filter ).then( function ( res ) {

						return res.buffer;

					} );

				} else {

					// Support for MeshoptDecoder 0.18 or earlier, without decodeGltfBufferAsync
					return decoder.ready.then( function () {

						const result = new ArrayBuffer( count * stride );
						decoder.decodeGltfBuffer( new Uint8Array( result ), count, stride, source, extensionDef.mode, extensionDef.filter );
						return result;

					} );

				}

			} );

		} else {

			return null;

		}

	}

}

/**
 * GPU Instancing Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Vendor/EXT_mesh_gpu_instancing
 *
 */
class GLTFMeshGpuInstancing {

	constructor( parser ) {

		this.name = EXTENSIONS.EXT_MESH_GPU_INSTANCING;
		this.parser = parser;

	}

	createNodeMesh( nodeIndex ) {

		const json = this.parser.json;
		const nodeDef = json.nodes[ nodeIndex ];

		if ( ! nodeDef.extensions || ! nodeDef.extensions[ this.name ] ||
			nodeDef.mesh === undefined ) {

			return null;

		}

		const meshDef = json.meshes[ nodeDef.mesh ];

		// No Points or Lines + Instancing support yet

		for ( const primitive of meshDef.primitives ) {

			if ( primitive.mode !== WEBGL_CONSTANTS.TRIANGLES &&
				 primitive.mode !== WEBGL_CONSTANTS.TRIANGLE_STRIP &&
				 primitive.mode !== WEBGL_CONSTANTS.TRIANGLE_FAN &&
				 primitive.mode !== undefined ) {

				return null;

			}

		}

		const extensionDef = nodeDef.extensions[ this.name ];
		const attributesDef = extensionDef.attributes;

		// @TODO: Can we support InstancedMesh + SkinnedMesh?

		const pending = [];
		const attributes = {};

		for ( const key in attributesDef ) {

			pending.push( this.parser.getDependency( 'accessor', attributesDef[ key ] ).then( accessor => {

				attributes[ key ] = accessor;
				return attributes[ key ];

			} ) );

		}

		if ( pending.length < 1 ) {

			return null;

		}

		pending.push( this.parser.createNodeMesh( nodeIndex ) );

		return Promise.all( pending ).then( results => {

			const nodeObject = results.pop();
			const meshes = nodeObject.isGroup ? nodeObject.children : [ nodeObject ];
			const count = results[ 0 ].count; // All attribute counts should be same
			const instancedMeshes = [];

			for ( const mesh of meshes ) {

				// Temporal variables
				const m = new Matrix4();
				const p = new Vector3();
				const q = new Quaternion();
				const s = new Vector3( 1, 1, 1 );

				const instancedMesh = new InstancedMesh( mesh.geometry, mesh.material, count );

				for ( let i = 0; i < count; i ++ ) {

					if ( attributes.TRANSLATION ) {

						p.fromBufferAttribute( attributes.TRANSLATION, i );

					}

					if ( attributes.ROTATION ) {

						q.fromBufferAttribute( attributes.ROTATION, i );

					}

					if ( attributes.SCALE ) {

						s.fromBufferAttribute( attributes.SCALE, i );

					}

					instancedMesh.setMatrixAt( i, m.compose( p, q, s ) );

				}

				// Add instance attributes to the geometry, excluding TRS.
				for ( const attributeName in attributes ) {

					if ( attributeName === '_COLOR_0' ) {

						const attr = attributes[ attributeName ];
						instancedMesh.instanceColor = new InstancedBufferAttribute( attr.array, attr.itemSize, attr.normalized );

					} else if ( attributeName !== 'TRANSLATION' &&
						 attributeName !== 'ROTATION' &&
						 attributeName !== 'SCALE' ) {

						mesh.geometry.setAttribute( attributeName, attributes[ attributeName ] );

					}

				}

				// Just in case
				Object3D.prototype.copy.call( instancedMesh, mesh );

				this.parser.assignFinalMaterial( instancedMesh );

				instancedMeshes.push( instancedMesh );

			}

			if ( nodeObject.isGroup ) {

				nodeObject.clear();

				nodeObject.add( ... instancedMeshes );

				return nodeObject;

			}

			return instancedMeshes[ 0 ];

		} );

	}

}

/* BINARY EXTENSION */
const BINARY_EXTENSION_HEADER_MAGIC = 'glTF';
const BINARY_EXTENSION_HEADER_LENGTH = 12;
const BINARY_EXTENSION_CHUNK_TYPES = { JSON: 0x4E4F534A, BIN: 0x004E4942 };

class GLTFBinaryExtension {

	constructor( data ) {

		this.name = EXTENSIONS.KHR_BINARY_GLTF;
		this.content = null;
		this.body = null;

		const headerView = new DataView( data, 0, BINARY_EXTENSION_HEADER_LENGTH );
		const textDecoder = new TextDecoder();

		this.header = {
			magic: textDecoder.decode( new Uint8Array( data.slice( 0, 4 ) ) ),
			version: headerView.getUint32( 4, true ),
			length: headerView.getUint32( 8, true )
		};

		if ( this.header.magic !== BINARY_EXTENSION_HEADER_MAGIC ) {

			throw new Error( 'THREE.GLTFLoader: Unsupported glTF-Binary header.' );

		} else if ( this.header.version < 2.0 ) {

			throw new Error( 'THREE.GLTFLoader: Legacy binary file detected.' );

		}

		const chunkContentsLength = this.header.length - BINARY_EXTENSION_HEADER_LENGTH;
		const chunkView = new DataView( data, BINARY_EXTENSION_HEADER_LENGTH );
		let chunkIndex = 0;

		while ( chunkIndex < chunkContentsLength ) {

			const chunkLength = chunkView.getUint32( chunkIndex, true );
			chunkIndex += 4;

			const chunkType = chunkView.getUint32( chunkIndex, true );
			chunkIndex += 4;

			if ( chunkType === BINARY_EXTENSION_CHUNK_TYPES.JSON ) {

				const contentArray = new Uint8Array( data, BINARY_EXTENSION_HEADER_LENGTH + chunkIndex, chunkLength );
				this.content = textDecoder.decode( contentArray );

			} else if ( chunkType === BINARY_EXTENSION_CHUNK_TYPES.BIN ) {

				const byteOffset = BINARY_EXTENSION_HEADER_LENGTH + chunkIndex;
				this.body = data.slice( byteOffset, byteOffset + chunkLength );

			}

			// Clients must ignore chunks with unknown types.

			chunkIndex += chunkLength;

		}

		if ( this.content === null ) {

			throw new Error( 'THREE.GLTFLoader: JSON content not found.' );

		}

	}

}

/**
 * DRACO Mesh Compression Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_draco_mesh_compression
 */
class GLTFDracoMeshCompressionExtension {

	constructor( json, dracoLoader ) {

		if ( ! dracoLoader ) {

			throw new Error( 'THREE.GLTFLoader: No DRACOLoader instance provided.' );

		}

		this.name = EXTENSIONS.KHR_DRACO_MESH_COMPRESSION;
		this.json = json;
		this.dracoLoader = dracoLoader;
		this.dracoLoader.preload();

	}

	decodePrimitive( primitive, parser ) {

		const json = this.json;
		const dracoLoader = this.dracoLoader;
		const bufferViewIndex = primitive.extensions[ this.name ].bufferView;
		const gltfAttributeMap = primitive.extensions[ this.name ].attributes;
		const threeAttributeMap = {};
		const attributeNormalizedMap = {};
		const attributeTypeMap = {};

		for ( const attributeName in gltfAttributeMap ) {

			const threeAttributeName = ATTRIBUTES[ attributeName ] || attributeName.toLowerCase();

			threeAttributeMap[ threeAttributeName ] = gltfAttributeMap[ attributeName ];

		}

		for ( const attributeName in primitive.attributes ) {

			const threeAttributeName = ATTRIBUTES[ attributeName ] || attributeName.toLowerCase();

			if ( gltfAttributeMap[ attributeName ] !== undefined ) {

				const accessorDef = json.accessors[ primitive.attributes[ attributeName ] ];
				const componentType = WEBGL_COMPONENT_TYPES[ accessorDef.componentType ];

				attributeTypeMap[ threeAttributeName ] = componentType.name;
				attributeNormalizedMap[ threeAttributeName ] = accessorDef.normalized === true;

			}

		}

		return parser.getDependency( 'bufferView', bufferViewIndex ).then( function ( bufferView ) {

			return new Promise( function ( resolve, reject ) {

				dracoLoader.decodeDracoFile( bufferView, function ( geometry ) {

					for ( const attributeName in geometry.attributes ) {

						const attribute = geometry.attributes[ attributeName ];
						const normalized = attributeNormalizedMap[ attributeName ];

						if ( normalized !== undefined ) attribute.normalized = normalized;

					}

					resolve( geometry );

				}, threeAttributeMap, attributeTypeMap, LinearSRGBColorSpace, reject );

			} );

		} );

	}

}

/**
 * Texture Transform Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_texture_transform
 */
class GLTFTextureTransformExtension {

	constructor() {

		this.name = EXTENSIONS.KHR_TEXTURE_TRANSFORM;

	}

	extendTexture( texture, transform ) {

		if ( ( transform.texCoord === undefined || transform.texCoord === texture.channel )
			&& transform.offset === undefined
			&& transform.rotation === undefined
			&& transform.scale === undefined ) {

			// See https://github.com/mrdoob/three.js/issues/21819.
			return texture;

		}

		texture = texture.clone();

		if ( transform.texCoord !== undefined ) {

			texture.channel = transform.texCoord;

		}

		if ( transform.offset !== undefined ) {

			texture.offset.fromArray( transform.offset );

		}

		if ( transform.rotation !== undefined ) {

			texture.rotation = transform.rotation;

		}

		if ( transform.scale !== undefined ) {

			texture.repeat.fromArray( transform.scale );

		}

		texture.needsUpdate = true;

		return texture;

	}

}

/**
 * Mesh Quantization Extension
 *
 * Specification: https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_mesh_quantization
 */
class GLTFMeshQuantizationExtension {

	constructor() {

		this.name = EXTENSIONS.KHR_MESH_QUANTIZATION;

	}

}

/*********************************/
/********** INTERPOLATION ********/
/*********************************/

// Spline Interpolation
// Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#appendix-c-spline-interpolation
class GLTFCubicSplineInterpolant extends Interpolant {

	constructor( parameterPositions, sampleValues, sampleSize, resultBuffer ) {

		super( parameterPositions, sampleValues, sampleSize, resultBuffer );

	}

	copySampleValue_( index ) {

		// Copies a sample value to the result buffer. See description of glTF
		// CUBICSPLINE values layout in interpolate_() function below.

		const result = this.resultBuffer,
			values = this.sampleValues,
			valueSize = this.valueSize,
			offset = index * valueSize * 3 + valueSize;

		for ( let i = 0; i !== valueSize; i ++ ) {

			result[ i ] = values[ offset + i ];

		}

		return result;

	}

	interpolate_( i1, t0, t, t1 ) {

		const result = this.resultBuffer;
		const values = this.sampleValues;
		const stride = this.valueSize;

		const stride2 = stride * 2;
		const stride3 = stride * 3;

		const td = t1 - t0;

		const p = ( t - t0 ) / td;
		const pp = p * p;
		const ppp = pp * p;

		const offset1 = i1 * stride3;
		const offset0 = offset1 - stride3;

		const s2 = - 2 * ppp + 3 * pp;
		const s3 = ppp - pp;
		const s0 = 1 - s2;
		const s1 = s3 - pp + p;

		// Layout of keyframe output values for CUBICSPLINE animations:
		//   [ inTangent_1, splineVertex_1, outTangent_1, inTangent_2, splineVertex_2, ... ]
		for ( let i = 0; i !== stride; i ++ ) {

			const p0 = values[ offset0 + i + stride ]; // splineVertex_k
			const m0 = values[ offset0 + i + stride2 ] * td; // outTangent_k * (t_k+1 - t_k)
			const p1 = values[ offset1 + i + stride ]; // splineVertex_k+1
			const m1 = values[ offset1 + i ] * td; // inTangent_k+1 * (t_k+1 - t_k)

			result[ i ] = s0 * p0 + s1 * m0 + s2 * p1 + s3 * m1;

		}

		return result;

	}

}

const _q = new Quaternion();

class GLTFCubicSplineQuaternionInterpolant extends GLTFCubicSplineInterpolant {

	interpolate_( i1, t0, t, t1 ) {

		const result = super.interpolate_( i1, t0, t, t1 );

		_q.fromArray( result ).normalize().toArray( result );

		return result;

	}

}


/*********************************/
/********** INTERNALS ************/
/*********************************/

/* CONSTANTS */

const WEBGL_CONSTANTS = {
	FLOAT: 5126,
	//FLOAT_MAT2: 35674,
	FLOAT_MAT3: 35675,
	FLOAT_MAT4: 35676,
	FLOAT_VEC2: 35664,
	FLOAT_VEC3: 35665,
	FLOAT_VEC4: 35666,
	LINEAR: 9729,
	REPEAT: 10497,
	SAMPLER_2D: 35678,
	POINTS: 0,
	LINES: 1,
	LINE_LOOP: 2,
	LINE_STRIP: 3,
	TRIANGLES: 4,
	TRIANGLE_STRIP: 5,
	TRIANGLE_FAN: 6,
	UNSIGNED_BYTE: 5121,
	UNSIGNED_SHORT: 5123
};

const WEBGL_COMPONENT_TYPES = {
	5120: Int8Array,
	5121: Uint8Array,
	5122: Int16Array,
	5123: Uint16Array,
	5125: Uint32Array,
	5126: Float32Array
};

const WEBGL_FILTERS = {
	9728: NearestFilter,
	9729: LinearFilter,
	9984: NearestMipmapNearestFilter,
	9985: LinearMipmapNearestFilter,
	9986: NearestMipmapLinearFilter,
	9987: LinearMipmapLinearFilter
};

const WEBGL_WRAPPINGS = {
	33071: ClampToEdgeWrapping,
	33648: MirroredRepeatWrapping,
	10497: RepeatWrapping
};

const WEBGL_TYPE_SIZES = {
	'SCALAR': 1,
	'VEC2': 2,
	'VEC3': 3,
	'VEC4': 4,
	'MAT2': 4,
	'MAT3': 9,
	'MAT4': 16
};

const ATTRIBUTES = {
	POSITION: 'position',
	NORMAL: 'normal',
	TANGENT: 'tangent',
	TEXCOORD_0: 'uv',
	TEXCOORD_1: 'uv1',
	TEXCOORD_2: 'uv2',
	TEXCOORD_3: 'uv3',
	COLOR_0: 'color',
	WEIGHTS_0: 'skinWeight',
	JOINTS_0: 'skinIndex',
};

const PATH_PROPERTIES = {
	scale: 'scale',
	translation: 'position',
	rotation: 'quaternion',
	weights: 'morphTargetInfluences'
};

const INTERPOLATION = {
	CUBICSPLINE: undefined, // We use a custom interpolant (GLTFCubicSplineInterpolation) for CUBICSPLINE tracks. Each
		                        // keyframe track will be initialized with a default interpolation type, then modified.
	LINEAR: InterpolateLinear,
	STEP: InterpolateDiscrete
};

const ALPHA_MODES = {
	OPAQUE: 'OPAQUE',
	MASK: 'MASK',
	BLEND: 'BLEND'
};

/**
 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#default-material
 */
function createDefaultMaterial( cache ) {

	if ( cache[ 'DefaultMaterial' ] === undefined ) {

		cache[ 'DefaultMaterial' ] = new MeshStandardMaterial( {
			color: 0xFFFFFF,
			emissive: 0x000000,
			metalness: 1,
			roughness: 1,
			transparent: false,
			depthTest: true,
			side: FrontSide
		} );

	}

	return cache[ 'DefaultMaterial' ];

}

function addUnknownExtensionsToUserData( knownExtensions, object, objectDef ) {

	// Add unknown glTF extensions to an object's userData.

	for ( const name in objectDef.extensions ) {

		if ( knownExtensions[ name ] === undefined ) {

			object.userData.gltfExtensions = object.userData.gltfExtensions || {};
			object.userData.gltfExtensions[ name ] = objectDef.extensions[ name ];

		}

	}

}

/**
 * @param {Object3D|Material|BufferGeometry} object
 * @param {GLTF.definition} gltfDef
 */
function assignExtrasToUserData( object, gltfDef ) {

	if ( gltfDef.extras !== undefined ) {

		if ( typeof gltfDef.extras === 'object' ) {

			Object.assign( object.userData, gltfDef.extras );

		} else {

			console.warn( 'THREE.GLTFLoader: Ignoring primitive type .extras, ' + gltfDef.extras );

		}

	}

}

/**
 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#morph-targets
 *
 * @param {BufferGeometry} geometry
 * @param {Array<GLTF.Target>} targets
 * @param {GLTFParser} parser
 * @return {Promise<BufferGeometry>}
 */
function addMorphTargets( geometry, targets, parser ) {

	let hasMorphPosition = false;
	let hasMorphNormal = false;
	let hasMorphColor = false;

	for ( let i = 0, il = targets.length; i < il; i ++ ) {

		const target = targets[ i ];

		if ( target.POSITION !== undefined ) hasMorphPosition = true;
		if ( target.NORMAL !== undefined ) hasMorphNormal = true;
		if ( target.COLOR_0 !== undefined ) hasMorphColor = true;

		if ( hasMorphPosition && hasMorphNormal && hasMorphColor ) break;

	}

	if ( ! hasMorphPosition && ! hasMorphNormal && ! hasMorphColor ) return Promise.resolve( geometry );

	const pendingPositionAccessors = [];
	const pendingNormalAccessors = [];
	const pendingColorAccessors = [];

	for ( let i = 0, il = targets.length; i < il; i ++ ) {

		const target = targets[ i ];

		if ( hasMorphPosition ) {

			const pendingAccessor = target.POSITION !== undefined
				? parser.getDependency( 'accessor', target.POSITION )
				: geometry.attributes.position;

			pendingPositionAccessors.push( pendingAccessor );

		}

		if ( hasMorphNormal ) {

			const pendingAccessor = target.NORMAL !== undefined
				? parser.getDependency( 'accessor', target.NORMAL )
				: geometry.attributes.normal;

			pendingNormalAccessors.push( pendingAccessor );

		}

		if ( hasMorphColor ) {

			const pendingAccessor = target.COLOR_0 !== undefined
				? parser.getDependency( 'accessor', target.COLOR_0 )
				: geometry.attributes.color;

			pendingColorAccessors.push( pendingAccessor );

		}

	}

	return Promise.all( [
		Promise.all( pendingPositionAccessors ),
		Promise.all( pendingNormalAccessors ),
		Promise.all( pendingColorAccessors )
	] ).then( function ( accessors ) {

		const morphPositions = accessors[ 0 ];
		const morphNormals = accessors[ 1 ];
		const morphColors = accessors[ 2 ];

		if ( hasMorphPosition ) geometry.morphAttributes.position = morphPositions;
		if ( hasMorphNormal ) geometry.morphAttributes.normal = morphNormals;
		if ( hasMorphColor ) geometry.morphAttributes.color = morphColors;
		geometry.morphTargetsRelative = true;

		return geometry;

	} );

}

/**
 * @param {Mesh} mesh
 * @param {GLTF.Mesh} meshDef
 */
function updateMorphTargets( mesh, meshDef ) {

	mesh.updateMorphTargets();

	if ( meshDef.weights !== undefined ) {

		for ( let i = 0, il = meshDef.weights.length; i < il; i ++ ) {

			mesh.morphTargetInfluences[ i ] = meshDef.weights[ i ];

		}

	}

	// .extras has user-defined data, so check that .extras.targetNames is an array.
	if ( meshDef.extras && Array.isArray( meshDef.extras.targetNames ) ) {

		const targetNames = meshDef.extras.targetNames;

		if ( mesh.morphTargetInfluences.length === targetNames.length ) {

			mesh.morphTargetDictionary = {};

			for ( let i = 0, il = targetNames.length; i < il; i ++ ) {

				mesh.morphTargetDictionary[ targetNames[ i ] ] = i;

			}

		} else {

			console.warn( 'THREE.GLTFLoader: Invalid extras.targetNames length. Ignoring names.' );

		}

	}

}

function createPrimitiveKey( primitiveDef ) {

	let geometryKey;

	const dracoExtension = primitiveDef.extensions && primitiveDef.extensions[ EXTENSIONS.KHR_DRACO_MESH_COMPRESSION ];

	if ( dracoExtension ) {

		geometryKey = 'draco:' + dracoExtension.bufferView
				+ ':' + dracoExtension.indices
				+ ':' + createAttributesKey( dracoExtension.attributes );

	} else {

		geometryKey = primitiveDef.indices + ':' + createAttributesKey( primitiveDef.attributes ) + ':' + primitiveDef.mode;

	}

	if ( primitiveDef.targets !== undefined ) {

		for ( let i = 0, il = primitiveDef.targets.length; i < il; i ++ ) {

			geometryKey += ':' + createAttributesKey( primitiveDef.targets[ i ] );

		}

	}

	return geometryKey;

}

function createAttributesKey( attributes ) {

	let attributesKey = '';

	const keys = Object.keys( attributes ).sort();

	for ( let i = 0, il = keys.length; i < il; i ++ ) {

		attributesKey += keys[ i ] + ':' + attributes[ keys[ i ] ] + ';';

	}

	return attributesKey;

}

function getNormalizedComponentScale( constructor ) {

	// Reference:
	// https://github.com/KhronosGroup/glTF/tree/master/extensions/2.0/Khronos/KHR_mesh_quantization#encoding-quantized-data

	switch ( constructor ) {

		case Int8Array:
			return 1 / 127;

		case Uint8Array:
			return 1 / 255;

		case Int16Array:
			return 1 / 32767;

		case Uint16Array:
			return 1 / 65535;

		default:
			throw new Error( 'THREE.GLTFLoader: Unsupported normalized accessor component type.' );

	}

}

function getImageURIMimeType( uri ) {

	if ( uri.search( /\.jpe?g($|\?)/i ) > 0 || uri.search( /^data\:image\/jpeg/ ) === 0 ) return 'image/jpeg';
	if ( uri.search( /\.webp($|\?)/i ) > 0 || uri.search( /^data\:image\/webp/ ) === 0 ) return 'image/webp';

	return 'image/png';

}

const _identityMatrix = new Matrix4();

/* GLTF PARSER */

class GLTFParser {

	constructor( json = {}, options = {} ) {

		this.json = json;
		this.extensions = {};
		this.plugins = {};
		this.options = options;

		// loader object cache
		this.cache = new GLTFRegistry();

		// associations between Three.js objects and glTF elements
		this.associations = new Map();

		// BufferGeometry caching
		this.primitiveCache = {};

		// Node cache
		this.nodeCache = {};

		// Object3D instance caches
		this.meshCache = { refs: {}, uses: {} };
		this.cameraCache = { refs: {}, uses: {} };
		this.lightCache = { refs: {}, uses: {} };

		this.sourceCache = {};
		this.textureCache = {};

		// Track node names, to ensure no duplicates
		this.nodeNamesUsed = {};

		// Use an ImageBitmapLoader if imageBitmaps are supported. Moves much of the
		// expensive work of uploading a texture to the GPU off the main thread.

		let isSafari = false;
		let isFirefox = false;
		let firefoxVersion = - 1;

		if ( typeof navigator !== 'undefined' ) {

			isSafari = /^((?!chrome|android).)*safari/i.test( navigator.userAgent ) === true;
			isFirefox = navigator.userAgent.indexOf( 'Firefox' ) > - 1;
			firefoxVersion = isFirefox ? navigator.userAgent.match( /Firefox\/([0-9]+)\./ )[ 1 ] : - 1;

		}

		if ( typeof createImageBitmap === 'undefined' || isSafari || ( isFirefox && firefoxVersion < 98 ) ) {

			this.textureLoader = new TextureLoader( this.options.manager );

		} else {

			this.textureLoader = new ImageBitmapLoader( this.options.manager );

		}

		this.textureLoader.setCrossOrigin( this.options.crossOrigin );
		this.textureLoader.setRequestHeader( this.options.requestHeader );

		this.fileLoader = new FileLoader( this.options.manager );
		this.fileLoader.setResponseType( 'arraybuffer' );

		if ( this.options.crossOrigin === 'use-credentials' ) {

			this.fileLoader.setWithCredentials( true );

		}

	}

	setExtensions( extensions ) {

		this.extensions = extensions;

	}

	setPlugins( plugins ) {

		this.plugins = plugins;

	}

	parse( onLoad, onError ) {

		const parser = this;
		const json = this.json;
		const extensions = this.extensions;

		// Clear the loader cache
		this.cache.removeAll();
		this.nodeCache = {};

		// Mark the special nodes/meshes in json for efficient parse
		this._invokeAll( function ( ext ) {

			return ext._markDefs && ext._markDefs();

		} );

		Promise.all( this._invokeAll( function ( ext ) {

			return ext.beforeRoot && ext.beforeRoot();

		} ) ).then( function () {

			return Promise.all( [

				parser.getDependencies( 'scene' ),
				parser.getDependencies( 'animation' ),
				parser.getDependencies( 'camera' ),

			] );

		} ).then( function ( dependencies ) {

			const result = {
				scene: dependencies[ 0 ][ json.scene || 0 ],
				scenes: dependencies[ 0 ],
				animations: dependencies[ 1 ],
				cameras: dependencies[ 2 ],
				asset: json.asset,
				parser: parser,
				userData: {}
			};

			addUnknownExtensionsToUserData( extensions, result, json );

			assignExtrasToUserData( result, json );

			return Promise.all( parser._invokeAll( function ( ext ) {

				return ext.afterRoot && ext.afterRoot( result );

			} ) ).then( function () {

				onLoad( result );

			} );

		} ).catch( onError );

	}

	/**
	 * Marks the special nodes/meshes in json for efficient parse.
	 */
	_markDefs() {

		const nodeDefs = this.json.nodes || [];
		const skinDefs = this.json.skins || [];
		const meshDefs = this.json.meshes || [];

		// Nothing in the node definition indicates whether it is a Bone or an
		// Object3D. Use the skins' joint references to mark bones.
		for ( let skinIndex = 0, skinLength = skinDefs.length; skinIndex < skinLength; skinIndex ++ ) {

			const joints = skinDefs[ skinIndex ].joints;

			for ( let i = 0, il = joints.length; i < il; i ++ ) {

				nodeDefs[ joints[ i ] ].isBone = true;

			}

		}

		// Iterate over all nodes, marking references to shared resources,
		// as well as skeleton joints.
		for ( let nodeIndex = 0, nodeLength = nodeDefs.length; nodeIndex < nodeLength; nodeIndex ++ ) {

			const nodeDef = nodeDefs[ nodeIndex ];

			if ( nodeDef.mesh !== undefined ) {

				this._addNodeRef( this.meshCache, nodeDef.mesh );

				// Nothing in the mesh definition indicates whether it is
				// a SkinnedMesh or Mesh. Use the node's mesh reference
				// to mark SkinnedMesh if node has skin.
				if ( nodeDef.skin !== undefined ) {

					meshDefs[ nodeDef.mesh ].isSkinnedMesh = true;

				}

			}

			if ( nodeDef.camera !== undefined ) {

				this._addNodeRef( this.cameraCache, nodeDef.camera );

			}

		}

	}

	/**
	 * Counts references to shared node / Object3D resources. These resources
	 * can be reused, or "instantiated", at multiple nodes in the scene
	 * hierarchy. Mesh, Camera, and Light instances are instantiated and must
	 * be marked. Non-scenegraph resources (like Materials, Geometries, and
	 * Textures) can be reused directly and are not marked here.
	 *
	 * Example: CesiumMilkTruck sample model reuses "Wheel" meshes.
	 */
	_addNodeRef( cache, index ) {

		if ( index === undefined ) return;

		if ( cache.refs[ index ] === undefined ) {

			cache.refs[ index ] = cache.uses[ index ] = 0;

		}

		cache.refs[ index ] ++;

	}

	/** Returns a reference to a shared resource, cloning it if necessary. */
	_getNodeRef( cache, index, object ) {

		if ( cache.refs[ index ] <= 1 ) return object;

		const ref = object.clone();

		// Propagates mappings to the cloned object, prevents mappings on the
		// original object from being lost.
		const updateMappings = ( original, clone ) => {

			const mappings = this.associations.get( original );
			if ( mappings != null ) {

				this.associations.set( clone, mappings );

			}

			for ( const [ i, child ] of original.children.entries() ) {

				updateMappings( child, clone.children[ i ] );

			}

		};

		updateMappings( object, ref );

		ref.name += '_instance_' + ( cache.uses[ index ] ++ );

		return ref;

	}

	_invokeOne( func ) {

		const extensions = Object.values( this.plugins );
		extensions.push( this );

		for ( let i = 0; i < extensions.length; i ++ ) {

			const result = func( extensions[ i ] );

			if ( result ) return result;

		}

		return null;

	}

	_invokeAll( func ) {

		const extensions = Object.values( this.plugins );
		extensions.unshift( this );

		const pending = [];

		for ( let i = 0; i < extensions.length; i ++ ) {

			const result = func( extensions[ i ] );

			if ( result ) pending.push( result );

		}

		return pending;

	}

	/**
	 * Requests the specified dependency asynchronously, with caching.
	 * @param {string} type
	 * @param {number} index
	 * @return {Promise<Object3D|Material|THREE.Texture|AnimationClip|ArrayBuffer|Object>}
	 */
	getDependency( type, index ) {

		const cacheKey = type + ':' + index;
		let dependency = this.cache.get( cacheKey );

		if ( ! dependency ) {

			switch ( type ) {

				case 'scene':
					dependency = this.loadScene( index );
					break;

				case 'node':
					dependency = this._invokeOne( function ( ext ) {

						return ext.loadNode && ext.loadNode( index );

					} );
					break;

				case 'mesh':
					dependency = this._invokeOne( function ( ext ) {

						return ext.loadMesh && ext.loadMesh( index );

					} );
					break;

				case 'accessor':
					dependency = this.loadAccessor( index );
					break;

				case 'bufferView':
					dependency = this._invokeOne( function ( ext ) {

						return ext.loadBufferView && ext.loadBufferView( index );

					} );
					break;

				case 'buffer':
					dependency = this.loadBuffer( index );
					break;

				case 'material':
					dependency = this._invokeOne( function ( ext ) {

						return ext.loadMaterial && ext.loadMaterial( index );

					} );
					break;

				case 'texture':
					dependency = this._invokeOne( function ( ext ) {

						return ext.loadTexture && ext.loadTexture( index );

					} );
					break;

				case 'skin':
					dependency = this.loadSkin( index );
					break;

				case 'animation':
					dependency = this._invokeOne( function ( ext ) {

						return ext.loadAnimation && ext.loadAnimation( index );

					} );
					break;

				case 'camera':
					dependency = this.loadCamera( index );
					break;

				default:
					dependency = this._invokeOne( function ( ext ) {

						return ext != this && ext.getDependency && ext.getDependency( type, index );

					} );

					if ( ! dependency ) {

						throw new Error( 'Unknown type: ' + type );

					}

					break;

			}

			this.cache.add( cacheKey, dependency );

		}

		return dependency;

	}

	/**
	 * Requests all dependencies of the specified type asynchronously, with caching.
	 * @param {string} type
	 * @return {Promise<Array<Object>>}
	 */
	getDependencies( type ) {

		let dependencies = this.cache.get( type );

		if ( ! dependencies ) {

			const parser = this;
			const defs = this.json[ type + ( type === 'mesh' ? 'es' : 's' ) ] || [];

			dependencies = Promise.all( defs.map( function ( def, index ) {

				return parser.getDependency( type, index );

			} ) );

			this.cache.add( type, dependencies );

		}

		return dependencies;

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#buffers-and-buffer-views
	 * @param {number} bufferIndex
	 * @return {Promise<ArrayBuffer>}
	 */
	loadBuffer( bufferIndex ) {

		const bufferDef = this.json.buffers[ bufferIndex ];
		const loader = this.fileLoader;

		if ( bufferDef.type && bufferDef.type !== 'arraybuffer' ) {

			throw new Error( 'THREE.GLTFLoader: ' + bufferDef.type + ' buffer type is not supported.' );

		}

		// If present, GLB container is required to be the first buffer.
		if ( bufferDef.uri === undefined && bufferIndex === 0 ) {

			return Promise.resolve( this.extensions[ EXTENSIONS.KHR_BINARY_GLTF ].body );

		}

		const options = this.options;

		return new Promise( function ( resolve, reject ) {

			loader.load( LoaderUtils.resolveURL( bufferDef.uri, options.path ), resolve, undefined, function () {

				reject( new Error( 'THREE.GLTFLoader: Failed to load buffer "' + bufferDef.uri + '".' ) );

			} );

		} );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#buffers-and-buffer-views
	 * @param {number} bufferViewIndex
	 * @return {Promise<ArrayBuffer>}
	 */
	loadBufferView( bufferViewIndex ) {

		const bufferViewDef = this.json.bufferViews[ bufferViewIndex ];

		return this.getDependency( 'buffer', bufferViewDef.buffer ).then( function ( buffer ) {

			const byteLength = bufferViewDef.byteLength || 0;
			const byteOffset = bufferViewDef.byteOffset || 0;
			return buffer.slice( byteOffset, byteOffset + byteLength );

		} );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#accessors
	 * @param {number} accessorIndex
	 * @return {Promise<BufferAttribute|InterleavedBufferAttribute>}
	 */
	loadAccessor( accessorIndex ) {

		const parser = this;
		const json = this.json;

		const accessorDef = this.json.accessors[ accessorIndex ];

		if ( accessorDef.bufferView === undefined && accessorDef.sparse === undefined ) {

			const itemSize = WEBGL_TYPE_SIZES[ accessorDef.type ];
			const TypedArray = WEBGL_COMPONENT_TYPES[ accessorDef.componentType ];
			const normalized = accessorDef.normalized === true;

			const array = new TypedArray( accessorDef.count * itemSize );
			return Promise.resolve( new BufferAttribute( array, itemSize, normalized ) );

		}

		const pendingBufferViews = [];

		if ( accessorDef.bufferView !== undefined ) {

			pendingBufferViews.push( this.getDependency( 'bufferView', accessorDef.bufferView ) );

		} else {

			pendingBufferViews.push( null );

		}

		if ( accessorDef.sparse !== undefined ) {

			pendingBufferViews.push( this.getDependency( 'bufferView', accessorDef.sparse.indices.bufferView ) );
			pendingBufferViews.push( this.getDependency( 'bufferView', accessorDef.sparse.values.bufferView ) );

		}

		return Promise.all( pendingBufferViews ).then( function ( bufferViews ) {

			const bufferView = bufferViews[ 0 ];

			const itemSize = WEBGL_TYPE_SIZES[ accessorDef.type ];
			const TypedArray = WEBGL_COMPONENT_TYPES[ accessorDef.componentType ];

			// For VEC3: itemSize is 3, elementBytes is 4, itemBytes is 12.
			const elementBytes = TypedArray.BYTES_PER_ELEMENT;
			const itemBytes = elementBytes * itemSize;
			const byteOffset = accessorDef.byteOffset || 0;
			const byteStride = accessorDef.bufferView !== undefined ? json.bufferViews[ accessorDef.bufferView ].byteStride : undefined;
			const normalized = accessorDef.normalized === true;
			let array, bufferAttribute;

			// The buffer is not interleaved if the stride is the item size in bytes.
			if ( byteStride && byteStride !== itemBytes ) {

				// Each "slice" of the buffer, as defined by 'count' elements of 'byteStride' bytes, gets its own InterleavedBuffer
				// This makes sure that IBA.count reflects accessor.count properly
				const ibSlice = Math.floor( byteOffset / byteStride );
				const ibCacheKey = 'InterleavedBuffer:' + accessorDef.bufferView + ':' + accessorDef.componentType + ':' + ibSlice + ':' + accessorDef.count;
				let ib = parser.cache.get( ibCacheKey );

				if ( ! ib ) {

					array = new TypedArray( bufferView, ibSlice * byteStride, accessorDef.count * byteStride / elementBytes );

					// Integer parameters to IB/IBA are in array elements, not bytes.
					ib = new InterleavedBuffer( array, byteStride / elementBytes );

					parser.cache.add( ibCacheKey, ib );

				}

				bufferAttribute = new InterleavedBufferAttribute( ib, itemSize, ( byteOffset % byteStride ) / elementBytes, normalized );

			} else {

				if ( bufferView === null ) {

					array = new TypedArray( accessorDef.count * itemSize );

				} else {

					array = new TypedArray( bufferView, byteOffset, accessorDef.count * itemSize );

				}

				bufferAttribute = new BufferAttribute( array, itemSize, normalized );

			}

			// https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#sparse-accessors
			if ( accessorDef.sparse !== undefined ) {

				const itemSizeIndices = WEBGL_TYPE_SIZES.SCALAR;
				const TypedArrayIndices = WEBGL_COMPONENT_TYPES[ accessorDef.sparse.indices.componentType ];

				const byteOffsetIndices = accessorDef.sparse.indices.byteOffset || 0;
				const byteOffsetValues = accessorDef.sparse.values.byteOffset || 0;

				const sparseIndices = new TypedArrayIndices( bufferViews[ 1 ], byteOffsetIndices, accessorDef.sparse.count * itemSizeIndices );
				const sparseValues = new TypedArray( bufferViews[ 2 ], byteOffsetValues, accessorDef.sparse.count * itemSize );

				if ( bufferView !== null ) {

					// Avoid modifying the original ArrayBuffer, if the bufferView wasn't initialized with zeroes.
					bufferAttribute = new BufferAttribute( bufferAttribute.array.slice(), bufferAttribute.itemSize, bufferAttribute.normalized );

				}

				for ( let i = 0, il = sparseIndices.length; i < il; i ++ ) {

					const index = sparseIndices[ i ];

					bufferAttribute.setX( index, sparseValues[ i * itemSize ] );
					if ( itemSize >= 2 ) bufferAttribute.setY( index, sparseValues[ i * itemSize + 1 ] );
					if ( itemSize >= 3 ) bufferAttribute.setZ( index, sparseValues[ i * itemSize + 2 ] );
					if ( itemSize >= 4 ) bufferAttribute.setW( index, sparseValues[ i * itemSize + 3 ] );
					if ( itemSize >= 5 ) throw new Error( 'THREE.GLTFLoader: Unsupported itemSize in sparse BufferAttribute.' );

				}

			}

			return bufferAttribute;

		} );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#textures
	 * @param {number} textureIndex
	 * @return {Promise<THREE.Texture|null>}
	 */
	loadTexture( textureIndex ) {

		const json = this.json;
		const options = this.options;
		const textureDef = json.textures[ textureIndex ];
		const sourceIndex = textureDef.source;
		const sourceDef = json.images[ sourceIndex ];

		let loader = this.textureLoader;

		if ( sourceDef.uri ) {

			const handler = options.manager.getHandler( sourceDef.uri );
			if ( handler !== null ) loader = handler;

		}

		return this.loadTextureImage( textureIndex, sourceIndex, loader );

	}

	loadTextureImage( textureIndex, sourceIndex, loader ) {

		const parser = this;
		const json = this.json;

		const textureDef = json.textures[ textureIndex ];
		const sourceDef = json.images[ sourceIndex ];

		const cacheKey = ( sourceDef.uri || sourceDef.bufferView ) + ':' + textureDef.sampler;

		if ( this.textureCache[ cacheKey ] ) {

			// See https://github.com/mrdoob/three.js/issues/21559.
			return this.textureCache[ cacheKey ];

		}

		const promise = this.loadImageSource( sourceIndex, loader ).then( function ( texture ) {

			texture.flipY = false;

			texture.name = textureDef.name || sourceDef.name || '';

			if ( texture.name === '' && typeof sourceDef.uri === 'string' && sourceDef.uri.startsWith( 'data:image/' ) === false ) {

				texture.name = sourceDef.uri;

			}

			const samplers = json.samplers || {};
			const sampler = samplers[ textureDef.sampler ] || {};

			texture.magFilter = WEBGL_FILTERS[ sampler.magFilter ] || LinearFilter;
			texture.minFilter = WEBGL_FILTERS[ sampler.minFilter ] || LinearMipmapLinearFilter;
			texture.wrapS = WEBGL_WRAPPINGS[ sampler.wrapS ] || RepeatWrapping;
			texture.wrapT = WEBGL_WRAPPINGS[ sampler.wrapT ] || RepeatWrapping;

			parser.associations.set( texture, { textures: textureIndex } );

			return texture;

		} ).catch( function () {

			return null;

		} );

		this.textureCache[ cacheKey ] = promise;

		return promise;

	}

	loadImageSource( sourceIndex, loader ) {

		const parser = this;
		const json = this.json;
		const options = this.options;

		if ( this.sourceCache[ sourceIndex ] !== undefined ) {

			return this.sourceCache[ sourceIndex ].then( ( texture ) => texture.clone() );

		}

		const sourceDef = json.images[ sourceIndex ];

		const URL = self.URL || self.webkitURL;

		let sourceURI = sourceDef.uri || '';
		let isObjectURL = false;

		if ( sourceDef.bufferView !== undefined ) {

			// Load binary image data from bufferView, if provided.

			sourceURI = parser.getDependency( 'bufferView', sourceDef.bufferView ).then( function ( bufferView ) {

				isObjectURL = true;
				const blob = new Blob( [ bufferView ], { type: sourceDef.mimeType } );
				sourceURI = URL.createObjectURL( blob );
				return sourceURI;

			} );

		} else if ( sourceDef.uri === undefined ) {

			throw new Error( 'THREE.GLTFLoader: Image ' + sourceIndex + ' is missing URI and bufferView' );

		}

		const promise = Promise.resolve( sourceURI ).then( function ( sourceURI ) {

			return new Promise( function ( resolve, reject ) {

				let onLoad = resolve;

				if ( loader.isImageBitmapLoader === true ) {

					onLoad = function ( imageBitmap ) {

						const texture = new Texture( imageBitmap );
						texture.needsUpdate = true;

						resolve( texture );

					};

				}

				loader.load( LoaderUtils.resolveURL( sourceURI, options.path ), onLoad, undefined, reject );

			} );

		} ).then( function ( texture ) {

			// Clean up resources and configure Texture.

			if ( isObjectURL === true ) {

				URL.revokeObjectURL( sourceURI );

			}

			texture.userData.mimeType = sourceDef.mimeType || getImageURIMimeType( sourceDef.uri );

			return texture;

		} ).catch( function ( error ) {

			console.error( 'THREE.GLTFLoader: Couldn\'t load texture', sourceURI );
			throw error;

		} );

		this.sourceCache[ sourceIndex ] = promise;
		return promise;

	}

	/**
	 * Asynchronously assigns a texture to the given material parameters.
	 * @param {Object} materialParams
	 * @param {string} mapName
	 * @param {Object} mapDef
	 * @return {Promise<Texture>}
	 */
	assignTexture( materialParams, mapName, mapDef, colorSpace ) {

		const parser = this;

		return this.getDependency( 'texture', mapDef.index ).then( function ( texture ) {

			if ( ! texture ) return null;

			if ( mapDef.texCoord !== undefined && mapDef.texCoord > 0 ) {

				texture = texture.clone();
				texture.channel = mapDef.texCoord;

			}

			if ( parser.extensions[ EXTENSIONS.KHR_TEXTURE_TRANSFORM ] ) {

				const transform = mapDef.extensions !== undefined ? mapDef.extensions[ EXTENSIONS.KHR_TEXTURE_TRANSFORM ] : undefined;

				if ( transform ) {

					const gltfReference = parser.associations.get( texture );
					texture = parser.extensions[ EXTENSIONS.KHR_TEXTURE_TRANSFORM ].extendTexture( texture, transform );
					parser.associations.set( texture, gltfReference );

				}

			}

			if ( colorSpace !== undefined ) {

				texture.colorSpace = colorSpace;

			}

			materialParams[ mapName ] = texture;

			return texture;

		} );

	}

	/**
	 * Assigns final material to a Mesh, Line, or Points instance. The instance
	 * already has a material (generated from the glTF material options alone)
	 * but reuse of the same glTF material may require multiple threejs materials
	 * to accommodate different primitive types, defines, etc. New materials will
	 * be created if necessary, and reused from a cache.
	 * @param  {Object3D} mesh Mesh, Line, or Points instance.
	 */
	assignFinalMaterial( mesh ) {

		const geometry = mesh.geometry;
		let material = mesh.material;

		const useDerivativeTangents = geometry.attributes.tangent === undefined;
		const useVertexColors = geometry.attributes.color !== undefined;
		const useFlatShading = geometry.attributes.normal === undefined;

		if ( mesh.isPoints ) {

			const cacheKey = 'PointsMaterial:' + material.uuid;

			let pointsMaterial = this.cache.get( cacheKey );

			if ( ! pointsMaterial ) {

				pointsMaterial = new PointsMaterial();
				Material.prototype.copy.call( pointsMaterial, material );
				pointsMaterial.color.copy( material.color );
				pointsMaterial.map = material.map;
				pointsMaterial.sizeAttenuation = false; // glTF spec says points should be 1px

				this.cache.add( cacheKey, pointsMaterial );

			}

			material = pointsMaterial;

		} else if ( mesh.isLine ) {

			const cacheKey = 'LineBasicMaterial:' + material.uuid;

			let lineMaterial = this.cache.get( cacheKey );

			if ( ! lineMaterial ) {

				lineMaterial = new LineBasicMaterial();
				Material.prototype.copy.call( lineMaterial, material );
				lineMaterial.color.copy( material.color );
				lineMaterial.map = material.map;

				this.cache.add( cacheKey, lineMaterial );

			}

			material = lineMaterial;

		}

		// Clone the material if it will be modified
		if ( useDerivativeTangents || useVertexColors || useFlatShading ) {

			let cacheKey = 'ClonedMaterial:' + material.uuid + ':';

			if ( useDerivativeTangents ) cacheKey += 'derivative-tangents:';
			if ( useVertexColors ) cacheKey += 'vertex-colors:';
			if ( useFlatShading ) cacheKey += 'flat-shading:';

			let cachedMaterial = this.cache.get( cacheKey );

			if ( ! cachedMaterial ) {

				cachedMaterial = material.clone();

				if ( useVertexColors ) cachedMaterial.vertexColors = true;
				if ( useFlatShading ) cachedMaterial.flatShading = true;

				if ( useDerivativeTangents ) {

					// https://github.com/mrdoob/three.js/issues/11438#issuecomment-507003995
					if ( cachedMaterial.normalScale ) cachedMaterial.normalScale.y *= - 1;
					if ( cachedMaterial.clearcoatNormalScale ) cachedMaterial.clearcoatNormalScale.y *= - 1;

				}

				this.cache.add( cacheKey, cachedMaterial );

				this.associations.set( cachedMaterial, this.associations.get( material ) );

			}

			material = cachedMaterial;

		}

		mesh.material = material;

	}

	getMaterialType( /* materialIndex */ ) {

		return MeshStandardMaterial;

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#materials
	 * @param {number} materialIndex
	 * @return {Promise<Material>}
	 */
	loadMaterial( materialIndex ) {

		const parser = this;
		const json = this.json;
		const extensions = this.extensions;
		const materialDef = json.materials[ materialIndex ];

		let materialType;
		const materialParams = {};
		const materialExtensions = materialDef.extensions || {};

		const pending = [];

		if ( materialExtensions[ EXTENSIONS.KHR_MATERIALS_UNLIT ] ) {

			const kmuExtension = extensions[ EXTENSIONS.KHR_MATERIALS_UNLIT ];
			materialType = kmuExtension.getMaterialType();
			pending.push( kmuExtension.extendParams( materialParams, materialDef, parser ) );

		} else {

			// Specification:
			// https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#metallic-roughness-material

			const metallicRoughness = materialDef.pbrMetallicRoughness || {};

			materialParams.color = new Color( 1.0, 1.0, 1.0 );
			materialParams.opacity = 1.0;

			if ( Array.isArray( metallicRoughness.baseColorFactor ) ) {

				const array = metallicRoughness.baseColorFactor;

				materialParams.color.setRGB( array[ 0 ], array[ 1 ], array[ 2 ], LinearSRGBColorSpace );
				materialParams.opacity = array[ 3 ];

			}

			if ( metallicRoughness.baseColorTexture !== undefined ) {

				pending.push( parser.assignTexture( materialParams, 'map', metallicRoughness.baseColorTexture, SRGBColorSpace ) );

			}

			materialParams.metalness = metallicRoughness.metallicFactor !== undefined ? metallicRoughness.metallicFactor : 1.0;
			materialParams.roughness = metallicRoughness.roughnessFactor !== undefined ? metallicRoughness.roughnessFactor : 1.0;

			if ( metallicRoughness.metallicRoughnessTexture !== undefined ) {

				pending.push( parser.assignTexture( materialParams, 'metalnessMap', metallicRoughness.metallicRoughnessTexture ) );
				pending.push( parser.assignTexture( materialParams, 'roughnessMap', metallicRoughness.metallicRoughnessTexture ) );

			}

			materialType = this._invokeOne( function ( ext ) {

				return ext.getMaterialType && ext.getMaterialType( materialIndex );

			} );

			pending.push( Promise.all( this._invokeAll( function ( ext ) {

				return ext.extendMaterialParams && ext.extendMaterialParams( materialIndex, materialParams );

			} ) ) );

		}

		if ( materialDef.doubleSided === true ) {

			materialParams.side = DoubleSide;

		}

		const alphaMode = materialDef.alphaMode || ALPHA_MODES.OPAQUE;

		if ( alphaMode === ALPHA_MODES.BLEND ) {

			materialParams.transparent = true;

			// See: https://github.com/mrdoob/three.js/issues/17706
			materialParams.depthWrite = false;

		} else {

			materialParams.transparent = false;

			if ( alphaMode === ALPHA_MODES.MASK ) {

				materialParams.alphaTest = materialDef.alphaCutoff !== undefined ? materialDef.alphaCutoff : 0.5;

			}

		}

		if ( materialDef.normalTexture !== undefined && materialType !== MeshBasicMaterial ) {

			pending.push( parser.assignTexture( materialParams, 'normalMap', materialDef.normalTexture ) );

			materialParams.normalScale = new Vector2( 1, 1 );

			if ( materialDef.normalTexture.scale !== undefined ) {

				const scale = materialDef.normalTexture.scale;

				materialParams.normalScale.set( scale, scale );

			}

		}

		if ( materialDef.occlusionTexture !== undefined && materialType !== MeshBasicMaterial ) {

			pending.push( parser.assignTexture( materialParams, 'aoMap', materialDef.occlusionTexture ) );

			if ( materialDef.occlusionTexture.strength !== undefined ) {

				materialParams.aoMapIntensity = materialDef.occlusionTexture.strength;

			}

		}

		if ( materialDef.emissiveFactor !== undefined && materialType !== MeshBasicMaterial ) {

			const emissiveFactor = materialDef.emissiveFactor;
			materialParams.emissive = new Color().setRGB( emissiveFactor[ 0 ], emissiveFactor[ 1 ], emissiveFactor[ 2 ], LinearSRGBColorSpace );

		}

		if ( materialDef.emissiveTexture !== undefined && materialType !== MeshBasicMaterial ) {

			pending.push( parser.assignTexture( materialParams, 'emissiveMap', materialDef.emissiveTexture, SRGBColorSpace ) );

		}

		return Promise.all( pending ).then( function () {

			const material = new materialType( materialParams );

			if ( materialDef.name ) material.name = materialDef.name;

			assignExtrasToUserData( material, materialDef );

			parser.associations.set( material, { materials: materialIndex } );

			if ( materialDef.extensions ) addUnknownExtensionsToUserData( extensions, material, materialDef );

			return material;

		} );

	}

	/** When Object3D instances are targeted by animation, they need unique names. */
	createUniqueName( originalName ) {

		const sanitizedName = PropertyBinding.sanitizeNodeName( originalName || '' );

		if ( sanitizedName in this.nodeNamesUsed ) {

			return sanitizedName + '_' + ( ++ this.nodeNamesUsed[ sanitizedName ] );

		} else {

			this.nodeNamesUsed[ sanitizedName ] = 0;

			return sanitizedName;

		}

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#geometry
	 *
	 * Creates BufferGeometries from primitives.
	 *
	 * @param {Array<GLTF.Primitive>} primitives
	 * @return {Promise<Array<BufferGeometry>>}
	 */
	loadGeometries( primitives ) {

		const parser = this;
		const extensions = this.extensions;
		const cache = this.primitiveCache;

		function createDracoPrimitive( primitive ) {

			return extensions[ EXTENSIONS.KHR_DRACO_MESH_COMPRESSION ]
				.decodePrimitive( primitive, parser )
				.then( function ( geometry ) {

					return addPrimitiveAttributes( geometry, primitive, parser );

				} );

		}

		const pending = [];

		for ( let i = 0, il = primitives.length; i < il; i ++ ) {

			const primitive = primitives[ i ];
			const cacheKey = createPrimitiveKey( primitive );

			// See if we've already created this geometry
			const cached = cache[ cacheKey ];

			if ( cached ) {

				// Use the cached geometry if it exists
				pending.push( cached.promise );

			} else {

				let geometryPromise;

				if ( primitive.extensions && primitive.extensions[ EXTENSIONS.KHR_DRACO_MESH_COMPRESSION ] ) {

					// Use DRACO geometry if available
					geometryPromise = createDracoPrimitive( primitive );

				} else {

					// Otherwise create a new geometry
					geometryPromise = addPrimitiveAttributes( new BufferGeometry(), primitive, parser );

				}

				// Cache this geometry
				cache[ cacheKey ] = { primitive: primitive, promise: geometryPromise };

				pending.push( geometryPromise );

			}

		}

		return Promise.all( pending );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/blob/master/specification/2.0/README.md#meshes
	 * @param {number} meshIndex
	 * @return {Promise<Group|Mesh|SkinnedMesh>}
	 */
	loadMesh( meshIndex ) {

		const parser = this;
		const json = this.json;
		const extensions = this.extensions;

		const meshDef = json.meshes[ meshIndex ];
		const primitives = meshDef.primitives;

		const pending = [];

		for ( let i = 0, il = primitives.length; i < il; i ++ ) {

			const material = primitives[ i ].material === undefined
				? createDefaultMaterial( this.cache )
				: this.getDependency( 'material', primitives[ i ].material );

			pending.push( material );

		}

		pending.push( parser.loadGeometries( primitives ) );

		return Promise.all( pending ).then( function ( results ) {

			const materials = results.slice( 0, results.length - 1 );
			const geometries = results[ results.length - 1 ];

			const meshes = [];

			for ( let i = 0, il = geometries.length; i < il; i ++ ) {

				const geometry = geometries[ i ];
				const primitive = primitives[ i ];

				// 1. create Mesh

				let mesh;

				const material = materials[ i ];

				if ( primitive.mode === WEBGL_CONSTANTS.TRIANGLES ||
						primitive.mode === WEBGL_CONSTANTS.TRIANGLE_STRIP ||
						primitive.mode === WEBGL_CONSTANTS.TRIANGLE_FAN ||
						primitive.mode === undefined ) {

					// .isSkinnedMesh isn't in glTF spec. See ._markDefs()
					mesh = meshDef.isSkinnedMesh === true
						? new SkinnedMesh( geometry, material )
						: new Mesh( geometry, material );

					if ( mesh.isSkinnedMesh === true ) {

						// normalize skin weights to fix malformed assets (see #15319)
						mesh.normalizeSkinWeights();

					}

					if ( primitive.mode === WEBGL_CONSTANTS.TRIANGLE_STRIP ) {

						mesh.geometry = toTrianglesDrawMode( mesh.geometry, TriangleStripDrawMode );

					} else if ( primitive.mode === WEBGL_CONSTANTS.TRIANGLE_FAN ) {

						mesh.geometry = toTrianglesDrawMode( mesh.geometry, TriangleFanDrawMode );

					}

				} else if ( primitive.mode === WEBGL_CONSTANTS.LINES ) {

					mesh = new LineSegments( geometry, material );

				} else if ( primitive.mode === WEBGL_CONSTANTS.LINE_STRIP ) {

					mesh = new Line( geometry, material );

				} else if ( primitive.mode === WEBGL_CONSTANTS.LINE_LOOP ) {

					mesh = new LineLoop( geometry, material );

				} else if ( primitive.mode === WEBGL_CONSTANTS.POINTS ) {

					mesh = new Points( geometry, material );

				} else {

					throw new Error( 'THREE.GLTFLoader: Primitive mode unsupported: ' + primitive.mode );

				}

				if ( Object.keys( mesh.geometry.morphAttributes ).length > 0 ) {

					updateMorphTargets( mesh, meshDef );

				}

				mesh.name = parser.createUniqueName( meshDef.name || ( 'mesh_' + meshIndex ) );

				assignExtrasToUserData( mesh, meshDef );

				if ( primitive.extensions ) addUnknownExtensionsToUserData( extensions, mesh, primitive );

				parser.assignFinalMaterial( mesh );

				meshes.push( mesh );

			}

			for ( let i = 0, il = meshes.length; i < il; i ++ ) {

				parser.associations.set( meshes[ i ], {
					meshes: meshIndex,
					primitives: i
				} );

			}

			if ( meshes.length === 1 ) {

				if ( meshDef.extensions ) addUnknownExtensionsToUserData( extensions, meshes[ 0 ], meshDef );

				return meshes[ 0 ];

			}

			const group = new Group();

			if ( meshDef.extensions ) addUnknownExtensionsToUserData( extensions, group, meshDef );

			parser.associations.set( group, { meshes: meshIndex } );

			for ( let i = 0, il = meshes.length; i < il; i ++ ) {

				group.add( meshes[ i ] );

			}

			return group;

		} );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#cameras
	 * @param {number} cameraIndex
	 * @return {Promise<THREE.Camera>}
	 */
	loadCamera( cameraIndex ) {

		let camera;
		const cameraDef = this.json.cameras[ cameraIndex ];
		const params = cameraDef[ cameraDef.type ];

		if ( ! params ) {

			console.warn( 'THREE.GLTFLoader: Missing camera parameters.' );
			return;

		}

		if ( cameraDef.type === 'perspective' ) {

			camera = new PerspectiveCamera( MathUtils.radToDeg( params.yfov ), params.aspectRatio || 1, params.znear || 1, params.zfar || 2e6 );

		} else if ( cameraDef.type === 'orthographic' ) {

			camera = new OrthographicCamera( - params.xmag, params.xmag, params.ymag, - params.ymag, params.znear, params.zfar );

		}

		if ( cameraDef.name ) camera.name = this.createUniqueName( cameraDef.name );

		assignExtrasToUserData( camera, cameraDef );

		return Promise.resolve( camera );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#skins
	 * @param {number} skinIndex
	 * @return {Promise<Skeleton>}
	 */
	loadSkin( skinIndex ) {

		const skinDef = this.json.skins[ skinIndex ];

		const pending = [];

		for ( let i = 0, il = skinDef.joints.length; i < il; i ++ ) {

			pending.push( this._loadNodeShallow( skinDef.joints[ i ] ) );

		}

		if ( skinDef.inverseBindMatrices !== undefined ) {

			pending.push( this.getDependency( 'accessor', skinDef.inverseBindMatrices ) );

		} else {

			pending.push( null );

		}

		return Promise.all( pending ).then( function ( results ) {

			const inverseBindMatrices = results.pop();
			const jointNodes = results;

			// Note that bones (joint nodes) may or may not be in the
			// scene graph at this time.

			const bones = [];
			const boneInverses = [];

			for ( let i = 0, il = jointNodes.length; i < il; i ++ ) {

				const jointNode = jointNodes[ i ];

				if ( jointNode ) {

					bones.push( jointNode );

					const mat = new Matrix4();

					if ( inverseBindMatrices !== null ) {

						mat.fromArray( inverseBindMatrices.array, i * 16 );

					}

					boneInverses.push( mat );

				} else {

					console.warn( 'THREE.GLTFLoader: Joint "%s" could not be found.', skinDef.joints[ i ] );

				}

			}

			return new Skeleton( bones, boneInverses );

		} );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#animations
	 * @param {number} animationIndex
	 * @return {Promise<AnimationClip>}
	 */
	loadAnimation( animationIndex ) {

		const json = this.json;
		const parser = this;

		const animationDef = json.animations[ animationIndex ];
		const animationName = animationDef.name ? animationDef.name : 'animation_' + animationIndex;

		const pendingNodes = [];
		const pendingInputAccessors = [];
		const pendingOutputAccessors = [];
		const pendingSamplers = [];
		const pendingTargets = [];

		for ( let i = 0, il = animationDef.channels.length; i < il; i ++ ) {

			const channel = animationDef.channels[ i ];
			const sampler = animationDef.samplers[ channel.sampler ];
			const target = channel.target;
			const name = target.node;
			const input = animationDef.parameters !== undefined ? animationDef.parameters[ sampler.input ] : sampler.input;
			const output = animationDef.parameters !== undefined ? animationDef.parameters[ sampler.output ] : sampler.output;

			if ( target.node === undefined ) continue;

			pendingNodes.push( this.getDependency( 'node', name ) );
			pendingInputAccessors.push( this.getDependency( 'accessor', input ) );
			pendingOutputAccessors.push( this.getDependency( 'accessor', output ) );
			pendingSamplers.push( sampler );
			pendingTargets.push( target );

		}

		return Promise.all( [

			Promise.all( pendingNodes ),
			Promise.all( pendingInputAccessors ),
			Promise.all( pendingOutputAccessors ),
			Promise.all( pendingSamplers ),
			Promise.all( pendingTargets )

		] ).then( function ( dependencies ) {

			const nodes = dependencies[ 0 ];
			const inputAccessors = dependencies[ 1 ];
			const outputAccessors = dependencies[ 2 ];
			const samplers = dependencies[ 3 ];
			const targets = dependencies[ 4 ];

			const tracks = [];

			for ( let i = 0, il = nodes.length; i < il; i ++ ) {

				const node = nodes[ i ];
				const inputAccessor = inputAccessors[ i ];
				const outputAccessor = outputAccessors[ i ];
				const sampler = samplers[ i ];
				const target = targets[ i ];

				if ( node === undefined ) continue;

				if ( node.updateMatrix ) {

					node.updateMatrix();

				}

				const createdTracks = parser._createAnimationTracks( node, inputAccessor, outputAccessor, sampler, target );

				if ( createdTracks ) {

					for ( let k = 0; k < createdTracks.length; k ++ ) {

						tracks.push( createdTracks[ k ] );

					}

				}

			}

			return new AnimationClip( animationName, undefined, tracks );

		} );

	}

	createNodeMesh( nodeIndex ) {

		const json = this.json;
		const parser = this;
		const nodeDef = json.nodes[ nodeIndex ];

		if ( nodeDef.mesh === undefined ) return null;

		return parser.getDependency( 'mesh', nodeDef.mesh ).then( function ( mesh ) {

			const node = parser._getNodeRef( parser.meshCache, nodeDef.mesh, mesh );

			// if weights are provided on the node, override weights on the mesh.
			if ( nodeDef.weights !== undefined ) {

				node.traverse( function ( o ) {

					if ( ! o.isMesh ) return;

					for ( let i = 0, il = nodeDef.weights.length; i < il; i ++ ) {

						o.morphTargetInfluences[ i ] = nodeDef.weights[ i ];

					}

				} );

			}

			return node;

		} );

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#nodes-and-hierarchy
	 * @param {number} nodeIndex
	 * @return {Promise<Object3D>}
	 */
	loadNode( nodeIndex ) {

		const json = this.json;
		const parser = this;

		const nodeDef = json.nodes[ nodeIndex ];

		const nodePending = parser._loadNodeShallow( nodeIndex );

		const childPending = [];
		const childrenDef = nodeDef.children || [];

		for ( let i = 0, il = childrenDef.length; i < il; i ++ ) {

			childPending.push( parser.getDependency( 'node', childrenDef[ i ] ) );

		}

		const skeletonPending = nodeDef.skin === undefined
			? Promise.resolve( null )
			: parser.getDependency( 'skin', nodeDef.skin );

		return Promise.all( [
			nodePending,
			Promise.all( childPending ),
			skeletonPending
		] ).then( function ( results ) {

			const node = results[ 0 ];
			const children = results[ 1 ];
			const skeleton = results[ 2 ];

			if ( skeleton !== null ) {

				// This full traverse should be fine because
				// child glTF nodes have not been added to this node yet.
				node.traverse( function ( mesh ) {

					if ( ! mesh.isSkinnedMesh ) return;

					mesh.bind( skeleton, _identityMatrix );

				} );

			}

			for ( let i = 0, il = children.length; i < il; i ++ ) {

				node.add( children[ i ] );

			}

			return node;

		} );

	}

	// ._loadNodeShallow() parses a single node.
	// skin and child nodes are created and added in .loadNode() (no '_' prefix).
	_loadNodeShallow( nodeIndex ) {

		const json = this.json;
		const extensions = this.extensions;
		const parser = this;

		// This method is called from .loadNode() and .loadSkin().
		// Cache a node to avoid duplication.

		if ( this.nodeCache[ nodeIndex ] !== undefined ) {

			return this.nodeCache[ nodeIndex ];

		}

		const nodeDef = json.nodes[ nodeIndex ];

		// reserve node's name before its dependencies, so the root has the intended name.
		const nodeName = nodeDef.name ? parser.createUniqueName( nodeDef.name ) : '';

		const pending = [];

		const meshPromise = parser._invokeOne( function ( ext ) {

			return ext.createNodeMesh && ext.createNodeMesh( nodeIndex );

		} );

		if ( meshPromise ) {

			pending.push( meshPromise );

		}

		if ( nodeDef.camera !== undefined ) {

			pending.push( parser.getDependency( 'camera', nodeDef.camera ).then( function ( camera ) {

				return parser._getNodeRef( parser.cameraCache, nodeDef.camera, camera );

			} ) );

		}

		parser._invokeAll( function ( ext ) {

			return ext.createNodeAttachment && ext.createNodeAttachment( nodeIndex );

		} ).forEach( function ( promise ) {

			pending.push( promise );

		} );

		this.nodeCache[ nodeIndex ] = Promise.all( pending ).then( function ( objects ) {

			let node;

			// .isBone isn't in glTF spec. See ._markDefs
			if ( nodeDef.isBone === true ) {

				node = new Bone();

			} else if ( objects.length > 1 ) {

				node = new Group();

			} else if ( objects.length === 1 ) {

				node = objects[ 0 ];

			} else {

				node = new Object3D();

			}

			if ( node !== objects[ 0 ] ) {

				for ( let i = 0, il = objects.length; i < il; i ++ ) {

					node.add( objects[ i ] );

				}

			}

			if ( nodeDef.name ) {

				node.userData.name = nodeDef.name;
				node.name = nodeName;

			}

			assignExtrasToUserData( node, nodeDef );

			if ( nodeDef.extensions ) addUnknownExtensionsToUserData( extensions, node, nodeDef );

			if ( nodeDef.matrix !== undefined ) {

				const matrix = new Matrix4();
				matrix.fromArray( nodeDef.matrix );
				node.applyMatrix4( matrix );

			} else {

				if ( nodeDef.translation !== undefined ) {

					node.position.fromArray( nodeDef.translation );

				}

				if ( nodeDef.rotation !== undefined ) {

					node.quaternion.fromArray( nodeDef.rotation );

				}

				if ( nodeDef.scale !== undefined ) {

					node.scale.fromArray( nodeDef.scale );

				}

			}

			if ( ! parser.associations.has( node ) ) {

				parser.associations.set( node, {} );

			}

			parser.associations.get( node ).nodes = nodeIndex;

			return node;

		} );

		return this.nodeCache[ nodeIndex ];

	}

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#scenes
	 * @param {number} sceneIndex
	 * @return {Promise<Group>}
	 */
	loadScene( sceneIndex ) {

		const extensions = this.extensions;
		const sceneDef = this.json.scenes[ sceneIndex ];
		const parser = this;

		// Loader returns Group, not Scene.
		// See: https://github.com/mrdoob/three.js/issues/18342#issuecomment-578981172
		const scene = new Group();
		if ( sceneDef.name ) scene.name = parser.createUniqueName( sceneDef.name );

		assignExtrasToUserData( scene, sceneDef );

		if ( sceneDef.extensions ) addUnknownExtensionsToUserData( extensions, scene, sceneDef );

		const nodeIds = sceneDef.nodes || [];

		const pending = [];

		for ( let i = 0, il = nodeIds.length; i < il; i ++ ) {

			pending.push( parser.getDependency( 'node', nodeIds[ i ] ) );

		}

		return Promise.all( pending ).then( function ( nodes ) {

			for ( let i = 0, il = nodes.length; i < il; i ++ ) {

				scene.add( nodes[ i ] );

			}

			// Removes dangling associations, associations that reference a node that
			// didn't make it into the scene.
			const reduceAssociations = ( node ) => {

				const reducedAssociations = new Map();

				for ( const [ key, value ] of parser.associations ) {

					if ( key instanceof Material || key instanceof Texture ) {

						reducedAssociations.set( key, value );

					}

				}

				node.traverse( ( node ) => {

					const mappings = parser.associations.get( node );

					if ( mappings != null ) {

						reducedAssociations.set( node, mappings );

					}

				} );

				return reducedAssociations;

			};

			parser.associations = reduceAssociations( scene );

			return scene;

		} );

	}

	_createAnimationTracks( node, inputAccessor, outputAccessor, sampler, target ) {

		const tracks = [];

		const targetName = node.name ? node.name : node.uuid;
		const targetNames = [];

		if ( PATH_PROPERTIES[ target.path ] === PATH_PROPERTIES.weights ) {

			node.traverse( function ( object ) {

				if ( object.morphTargetInfluences ) {

					targetNames.push( object.name ? object.name : object.uuid );

				}

			} );

		} else {

			targetNames.push( targetName );

		}

		let TypedKeyframeTrack;

		switch ( PATH_PROPERTIES[ target.path ] ) {

			case PATH_PROPERTIES.weights:

				TypedKeyframeTrack = NumberKeyframeTrack;
				break;

			case PATH_PROPERTIES.rotation:

				TypedKeyframeTrack = QuaternionKeyframeTrack;
				break;

			case PATH_PROPERTIES.position:
			case PATH_PROPERTIES.scale:

				TypedKeyframeTrack = VectorKeyframeTrack;
				break;

			default:

				switch ( outputAccessor.itemSize ) {

					case 1:
						TypedKeyframeTrack = NumberKeyframeTrack;
						break;
					case 2:
					case 3:
					default:
						TypedKeyframeTrack = VectorKeyframeTrack;
						break;

				}

				break;

		}

		const interpolation = sampler.interpolation !== undefined ? INTERPOLATION[ sampler.interpolation ] : InterpolateLinear;


		const outputArray = this._getArrayFromAccessor( outputAccessor );

		for ( let j = 0, jl = targetNames.length; j < jl; j ++ ) {

			const track = new TypedKeyframeTrack(
				targetNames[ j ] + '.' + PATH_PROPERTIES[ target.path ],
				inputAccessor.array,
				outputArray,
				interpolation
			);

			// Override interpolation with custom factory method.
			if ( sampler.interpolation === 'CUBICSPLINE' ) {

				this._createCubicSplineTrackInterpolant( track );

			}

			tracks.push( track );

		}

		return tracks;

	}

	_getArrayFromAccessor( accessor ) {

		let outputArray = accessor.array;

		if ( accessor.normalized ) {

			const scale = getNormalizedComponentScale( outputArray.constructor );
			const scaled = new Float32Array( outputArray.length );

			for ( let j = 0, jl = outputArray.length; j < jl; j ++ ) {

				scaled[ j ] = outputArray[ j ] * scale;

			}

			outputArray = scaled;

		}

		return outputArray;

	}

	_createCubicSplineTrackInterpolant( track ) {

		track.createInterpolant = function InterpolantFactoryMethodGLTFCubicSpline( result ) {

			// A CUBICSPLINE keyframe in glTF has three output values for each input value,
			// representing inTangent, splineVertex, and outTangent. As a result, track.getValueSize()
			// must be divided by three to get the interpolant's sampleSize argument.

			const interpolantType = ( this instanceof QuaternionKeyframeTrack ) ? GLTFCubicSplineQuaternionInterpolant : GLTFCubicSplineInterpolant;

			return new interpolantType( this.times, this.values, this.getValueSize() / 3, result );

		};

		// Mark as CUBICSPLINE. `track.getInterpolation()` doesn't support custom interpolants.
		track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline = true;

	}

}

/**
 * @param {BufferGeometry} geometry
 * @param {GLTF.Primitive} primitiveDef
 * @param {GLTFParser} parser
 */
function computeBounds( geometry, primitiveDef, parser ) {

	const attributes = primitiveDef.attributes;

	const box = new Box3();

	if ( attributes.POSITION !== undefined ) {

		const accessor = parser.json.accessors[ attributes.POSITION ];

		const min = accessor.min;
		const max = accessor.max;

		// glTF requires 'min' and 'max', but VRM (which extends glTF) currently ignores that requirement.

		if ( min !== undefined && max !== undefined ) {

			box.set(
				new Vector3( min[ 0 ], min[ 1 ], min[ 2 ] ),
				new Vector3( max[ 0 ], max[ 1 ], max[ 2 ] )
			);

			if ( accessor.normalized ) {

				const boxScale = getNormalizedComponentScale( WEBGL_COMPONENT_TYPES[ accessor.componentType ] );
				box.min.multiplyScalar( boxScale );
				box.max.multiplyScalar( boxScale );

			}

		} else {

			console.warn( 'THREE.GLTFLoader: Missing min/max properties for accessor POSITION.' );

			return;

		}

	} else {

		return;

	}

	const targets = primitiveDef.targets;

	if ( targets !== undefined ) {

		const maxDisplacement = new Vector3();
		const vector = new Vector3();

		for ( let i = 0, il = targets.length; i < il; i ++ ) {

			const target = targets[ i ];

			if ( target.POSITION !== undefined ) {

				const accessor = parser.json.accessors[ target.POSITION ];
				const min = accessor.min;
				const max = accessor.max;

				// glTF requires 'min' and 'max', but VRM (which extends glTF) currently ignores that requirement.

				if ( min !== undefined && max !== undefined ) {

					// we need to get max of absolute components because target weight is [-1,1]
					vector.setX( Math.max( Math.abs( min[ 0 ] ), Math.abs( max[ 0 ] ) ) );
					vector.setY( Math.max( Math.abs( min[ 1 ] ), Math.abs( max[ 1 ] ) ) );
					vector.setZ( Math.max( Math.abs( min[ 2 ] ), Math.abs( max[ 2 ] ) ) );


					if ( accessor.normalized ) {

						const boxScale = getNormalizedComponentScale( WEBGL_COMPONENT_TYPES[ accessor.componentType ] );
						vector.multiplyScalar( boxScale );

					}

					// Note: this assumes that the sum of all weights is at most 1. This isn't quite correct - it's more conservative
					// to assume that each target can have a max weight of 1. However, for some use cases - notably, when morph targets
					// are used to implement key-frame animations and as such only two are active at a time - this results in very large
					// boxes. So for now we make a box that's sometimes a touch too small but is hopefully mostly of reasonable size.
					maxDisplacement.max( vector );

				} else {

					console.warn( 'THREE.GLTFLoader: Missing min/max properties for accessor POSITION.' );

				}

			}

		}

		// As per comment above this box isn't conservative, but has a reasonable size for a very large number of morph targets.
		box.expandByVector( maxDisplacement );

	}

	geometry.boundingBox = box;

	const sphere = new Sphere();

	box.getCenter( sphere.center );
	sphere.radius = box.min.distanceTo( box.max ) / 2;

	geometry.boundingSphere = sphere;

}

/**
 * @param {BufferGeometry} geometry
 * @param {GLTF.Primitive} primitiveDef
 * @param {GLTFParser} parser
 * @return {Promise<BufferGeometry>}
 */
function addPrimitiveAttributes( geometry, primitiveDef, parser ) {

	const attributes = primitiveDef.attributes;

	const pending = [];

	function assignAttributeAccessor( accessorIndex, attributeName ) {

		return parser.getDependency( 'accessor', accessorIndex )
			.then( function ( accessor ) {

				geometry.setAttribute( attributeName, accessor );

			} );

	}

	for ( const gltfAttributeName in attributes ) {

		const threeAttributeName = ATTRIBUTES[ gltfAttributeName ] || gltfAttributeName.toLowerCase();

		// Skip attributes already provided by e.g. Draco extension.
		if ( threeAttributeName in geometry.attributes ) continue;

		pending.push( assignAttributeAccessor( attributes[ gltfAttributeName ], threeAttributeName ) );

	}

	if ( primitiveDef.indices !== undefined && ! geometry.index ) {

		const accessor = parser.getDependency( 'accessor', primitiveDef.indices ).then( function ( accessor ) {

			geometry.setIndex( accessor );

		} );

		pending.push( accessor );

	}

	if ( ColorManagement.workingColorSpace !== LinearSRGBColorSpace && 'COLOR_0' in attributes ) {

		console.warn( `THREE.GLTFLoader: Converting vertex colors from "srgb-linear" to "${ColorManagement.workingColorSpace}" not supported.` );

	}

	assignExtrasToUserData( geometry, primitiveDef );

	computeBounds( geometry, primitiveDef, parser );

	return Promise.all( pending ).then( function () {

		return primitiveDef.targets !== undefined
			? addMorphTargets( geometry, primitiveDef.targets, parser )
			: geometry;

	} );

}

/* ==== 內嵌結束 ==== */


const hasWindow = typeof window !== 'undefined';
const hasDocument = typeof document !== 'undefined';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

/* ---------------- 顏色小工具 ---------------- */
function hexRgb(hex) {
  const n = parseInt(String(hex || '#cccccc').replace('#', ''), 16);
  return [((n >> 16) & 255), ((n >> 8) & 255), (n & 255)];
}
function shade(hex, amt) {
  const [r, g, b] = hexRgb(hex);
  const c = v => clamp(Math.round(v + amt), 0, 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}
function rgba(hex, a) { const [r, g, b] = hexRgb(hex); return `rgba(${r},${g},${b},${a})`; }

/* ---------------- 種子衣物 fallback（parent 有給 helpers 時優先用 parent 的） -- */
const SEED_PALETTE = { dress: '#e88cae', dress2: '#b79ae0', blouse: '#fdf6ee', knit: '#f2a7c3',
  jeans: '#5b7fb8', skirt: '#fdfafc', coat: '#c49a72', heels: '#e86a92', bag: '#fdf6ee', headband: '#e8cf9a',
  sweater: '#a9c8dd', longskirt: '#c7c7c4', socks: '#e9edf2' };
const SEED_KIND_BY_NAME = { '粉色碎花洋裝': 'dress', '米白襯衫上衣': 'blouse', '經典藍牛仔褲': 'jeans',
  '櫻花粉針織上衣': 'knit', '白色百褶裙': 'skirt', '薰衣草連衣裙': 'dress2', '駝色長版外套': 'coat',
  '粉色蝴蝶結高跟鞋': 'heels', '奶油蝴蝶結包包': 'bag', '珍珠蝴蝶結髮箍': 'headband',
  '淺藍寬鬆毛衣': 'sweater', '淺灰長裙': 'longskirt', '白色短襪': 'socks' };
const COLOR_HEX = { '黑色': '#333333', '白色': '#f5f5f5', '灰色': '#9a9a9a', '紅色': '#d94f5c',
  '粉色': '#f2a7c3', '橘色': '#f2994a', '黃色': '#f2d24b', '綠色': '#6fbf73', '藍色': '#5b8dd9',
  '紫色': '#9b7ed9', '棕色': '#a9744f', '米色': '#e3d3b8', '其他': '#c9b8c4' };
function fallbackKind(it) { return (it && (it.kind || SEED_KIND_BY_NAME[it.name])) || null; }
function fallbackBase(it) {
  const k = fallbackKind(it);
  return (k && SEED_PALETTE[k]) || COLOR_HEX[it && it.color] || '#c9b8c4';
}
function resolveHelpers(helpers) {
  const h = helpers || {};
  return {
    itemKind: typeof h.itemKind === 'function' ? h.itemKind : fallbackKind,
    garmentBase: typeof h.garmentBase === 'function' ? h.garmentBase : fallbackBase,
  };
}

/* V3.3 預設 = 原型照片：紅棕及肩直髮+齊瀏海、圓框眼鏡、柔和鵝蛋臉、溫柔微笑、自然膚色 */
const DEFAULT_DOLL = { name: '小雪', hair: 5, faceShape: 'egg', hairColor: '#6e4230', expr: 0, eye: 2, iris: '#4a3220',
  brow: 0, nose: 0, lip: '#c97f8a', blush: 1, skin: '#f3d3b8', skinGloss: 35, elf: false, glasses: true,
  earSize: 50, earPos: 50, earRot: 50, height: 100, slim: 100, shoulder: 100, waist: 100, hip: 100, leg: 100 };
function normDoll(doll) { return Object.assign({}, DEFAULT_DOLL, doll || {}); }

/* ============================================================================
   bodyMetrics — 身體地標。身體與所有衣物都吃這組數字，滑桿即時塑形。
   基準（leg=100）：踝 .30 / 膝 1.90 / 臀 3.58 / 腰 4.48 / 胸 5.08 /
   肩 5.62 / 頸根 5.76 / 下巴約 6.02 / 眼 6.50 / 頭頂 7.18。
   leg 滑桿把臀以上整體上下移（腿變長、軀幹位置跟著移）；
   height 只縮放整個 group 的 Y（腳底留在地面）。
   ========================================================================== */
export function bodyMetrics(rawDoll) {
  const d = normDoll(rawDoll);
  const legShift = (clamp(d.leg, 60, 150) - 100) * 0.012;      // leg 75→-0.30, 135→+0.42
  const slimF = Math.pow(clamp(d.slim, 60, 160) / 100, 0.8);   // 整體豐盈度
  const hipY = 3.58 + legShift;
  const waistY = 4.48 + legShift, bustY = 5.08 + legShift;
  const shoulderY = 5.62 + legShift, neckBaseY = 5.76 + legShift;
  const headCY = 6.49 + legShift;                              // 頭心（頸可見長度約縮短 30%）
  const ankleY = 0.30;
  const kneeY = ankleY + (hipY - ankleY) * 0.52;
  const waistR = 0.40 * slimF * Math.pow(clamp(d.waist, 60, 160) / 100, 0.9);
  const hipR = 0.58 * slimF * Math.pow(clamp(d.hip, 60, 160) / 100, 0.9);
  const bustR = 0.55 * slimF;
  const shoulderX = 0.775 * Math.pow(clamp(d.shoulder, 60, 160) / 100, 0.9) * Math.sqrt(slimF);
  const legX = hipR * 0.52;                                    // 髖關節半距
  const h = clamp(d.height, 60, 150);
  const heightScale = h <= 100 ? 0.92 + 0.08 * (h - 75) / 25 : 1 + 0.08 * (h - 100) / 35;
  const m = {
    doll: d, slimF, legShift, heightScale,
    ankleY, kneeY, hipY, waistY, bustY, shoulderY, neckBaseY, headCY,
    chinY: headCY - 0.56, eyeY: headCY - 0.08, browY: headCY + 0.14,
    headR: { x: 0.50, y: 0.60, z: 0.49 },                      // 頭寬 1.00（加寬）、肩寬約 1.55
    waistR, hipR, bustR, shoulderX, legX, torsoZ: 0.72,        // 軀幹 lathe 的 z 壓扁比
    // 右側（+X）手臂/腿的關節點，左側鏡射 x
    arm: { shoulder: V3(shoulderX - 0.03, shoulderY - 0.03, 0),
           elbow: V3(shoulderX + 0.11, waistY + 0.20, 0.05),
           wrist: V3(shoulderX + 0.03, hipY + 0.20, 0.17) },
    leg: { hip: V3(legX, hipY - 0.05, 0), knee: V3(legX * 0.92, kneeY, 0.03),
           ankle: V3(legX * 0.85, ankleY, 0) },
    armR: { upper: 0.150 * Math.sqrt(slimF), fore: 0.112 * Math.sqrt(slimF) },
    legR: { thigh: 0.286 * Math.sqrt(slimF), calf: 0.192 * Math.sqrt(slimF) },
  };
  // 軀幹剖面關鍵點 [y, 半徑]（由下而上），衣物殼用同一剖面加偏移
  m.torsoKeys = [
    [hipY - 0.34, hipR * 0.84], [hipY - 0.02, hipR], [hipY + 0.38, hipR * 0.95],
    [waistY, waistR], [waistY + 0.34, waistR * 1.14], [bustY, bustR],
    [bustY + 0.28, bustR * 0.94], [shoulderY - 0.14, shoulderX * 0.76],
    [shoulderY + 0.02, shoulderX * 0.60], [neckBaseY, 0.315], [neckBaseY + 0.12, 0.20],
  ];
  m.radiusAt = makeRadiusAt(m.torsoKeys);
  return m;
}
function makeRadiusAt(keys) {
  return y => {
    const k = keys;
    if (y <= k[0][0]) return k[0][1];
    for (let i = 0; i < k.length - 1; i++) {
      if (y <= k[i + 1][0]) {
        const t = (y - k[i][0]) / Math.max(1e-6, k[i + 1][0] - k[i][0]);
        return lerp(k[i][1], k[i + 1][1], t * t * (3 - 2 * t));   // smoothstep 過渡
      }
    }
    return k[k.length - 1][1];
  };
}

/* ============================================================================
   modelMetrics — 使用者 GLB 模型（單一靜態網格、無骨架/表情、姿勢與服裝已烘焙：
   紅棕長直髮＋眼鏡、白高領短袖內搭深藍吊帶上衣與短褲、裸腿白襪黑鞋；右手食指上舉、左手下垂）。
   模型縮放到身高 7.18、腳底 y=0 後的地標/半徑；衣物殼半徑必須大於烘焙衛衣/寬褲
   才不會穿模。身高/身形改由整個 group 縮放（見 buildModelGroup），故此處 slim=100，
   肩寬/腰圍/臀圍/腿長對靜態模型不支援，一律以 100 計算。
   ========================================================================== */
export function modelMetrics(rawDoll) {
  const d = normDoll(rawDoll);
  const m = bodyMetrics(Object.assign({}, d, { slim: 100, shoulder: 100, waist: 100, hip: 100, leg: 100 }));
  m.isModel = true;
  const slimF = Math.pow(clamp(d.slim, 78, 130) / 100, 0.8);
  const legF = clamp(d.leg, 88, 112) / 100;
  const legShift = (legF - 1) * 3.73;
  m.slimF = slimF; m.legShift = legShift;
  m.ankleY = 0.55 * legF; m.kneeY = 1.92 * legF;
  m.hipY = 3.80 + legShift; m.waistY = 4.16 + legShift; m.bustY = 5.10 + legShift;
  m.shoulderY = 5.62 + legShift; m.neckBaseY = 5.88 + legShift; m.headCY = 6.70 + legShift;
  m.chinY = 6.12 + legShift; m.eyeY = 6.66 + legShift; m.browY = 6.84 + legShift;
  m.headR = { x: 0.44, y: 0.52, z: 0.46 };
  /* V3.2.3 自然身形：腰明顯收、臀/胸有曲線、肩斜（不再是等寬方盒軀幹） */
  m.waistR = 0.468 * slimF * Math.pow(clamp(d.waist, 75, 135) / 100, 0.9);
  m.hipR = 0.588 * slimF * Math.pow(clamp(d.hip, 80, 135) / 100, 0.9);
  m.bustR = 0.548 * slimF;
  m.shoulderX = 0.615 * Math.pow(clamp(d.shoulder, 80, 125) / 100, 0.9) * Math.sqrt(slimF);
  m.legX = 0.30;
  m.torsoZ = 0.76;
  const shF = clamp(d.shoulder, 80, 125) / 100, hipF = clamp(d.hip, 80, 135) / 100;
  /* V3.2.3 雙臂自然垂放（左右對稱）：上臂外展約 11°、肘近直、手垂在大腿旁。
     z 為殼/衣物 group local（group z=-0.08）；GLB 烘焙舉手在 deformModel 旋轉到同一路徑。 */
  const armPath = sgn => ({
    shoulder: V3(sgn * 0.585 * shF, 5.58 + legShift, 0.10),
    elbow: V3(sgn * 0.795 * Math.sqrt(shF), 4.66 + legShift * 0.92, 0.13),
    wrist: V3(sgn * 0.775, 3.78 + legShift * 0.85, 0.21),
  });
  m.armPaths = { '1': armPath(1), '-1': armPath(-1) };
  m.arm = m.armPaths['1'];
  m.leg = { hip: V3(0.30 * Math.sqrt(hipF), m.hipY, -0.10), knee: V3(0.262, m.kneeY, -0.11), ankle: V3(0.242, m.ankleY, -0.11) };
  m.armR = { upper: 0.155, fore: 0.120 };
  m.legR = { thigh: 0.258 * Math.sqrt(slimF), calf: 0.176 * Math.sqrt(slimF) };
  const L = legShift, wR = m.waistR, hR = m.hipR, bR = m.bustR;
  /* 連續平滑剖面曲線：臀→腰→胸→斜肩→頸，無折角 */
  m.torsoKeys = [
    [2.95 + L, hR * 0.76], [3.30 + L, hR * 0.93], [3.62 + L, hR], [3.88 + L, hR * 0.93],
    [4.16 + L, wR], [4.48 + L, wR * 1.06], [4.82 + L, bR * 0.93], [5.10 + L, bR],
    [5.34 + L, bR * 0.92], [5.52 + L, m.shoulderX * 0.90], [5.68 + L, 0.415],
    [5.84 + L, 0.295], [5.98 + L, 0.225], [6.10 + L, 0.205],
  ];
  m.radiusAt = makeRadiusAt(m.torsoKeys);
  return m;
}
const zOf = m => (m && m.isModel ? 0.76 : 0.74);   // 模型衣物橢圓截面，避免方盒感   // 軀幹殼 z 壓扁比（模型/程序化）

/* ---------------- 幾何小工具 ---------------- */
/* V3.2.3 膚色材質：細微漸層+斑點貼圖、低光澤，避免平板塑膠假人感 */
let skinTexCache = { key: '', tex: null };
function skinTexture(color) {
  if (!hasDocument) return null;
  if (skinTexCache.key === color && skinTexCache.tex) return skinTexCache.tex;
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, S);
  g.addColorStop(0, shade(color, 10)); g.addColorStop(0.55, color); g.addColorStop(1, shade(color, -12));
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  let seed = 47; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 2600; i++) {                       // 細微膚色變化
    ctx.fillStyle = rnd() < 0.5 ? rgba(shade(color, -26), 0.05 + rnd() * 0.07)
      : rgba(shade(color, 22), 0.05 + rnd() * 0.07);
    ctx.beginPath(); ctx.arc(rnd() * S, rnd() * S, 0.6 + rnd() * 2.2, 0, 7); ctx.fill();
  }
  for (let i = 0; i < 26; i++) {                         // 柔和暖色暈染
    const x = rnd() * S, y = rnd() * S, r = 18 + rnd() * 42;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, rgba(shade(color, rnd() < 0.5 ? -18 : 14), 0.10));
    rg.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = rg; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  if (skinTexCache.tex) skinTexCache.tex.dispose();
  skinTexCache = { key: color, tex };
  return tex;
}
function skinMat(doll) {
  const d = doll || DEFAULT_DOLL;
  const gloss = clamp(d.skinGloss == null ? 50 : d.skinGloss, 0, 100) / 100;
  const tex = skinTexture(d.skin);
  const mat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.86 - gloss * 0.24, metalness: 0, side: THREE.DoubleSide, vertexColors: true })
    : stdMat(d.skin, 0.8, { side: THREE.DoubleSide });
  if (tex) mat.userData.cachedMap = true;
  return mat;
}
function stdMat(color, rough, opts) {
  return new THREE.MeshStandardMaterial(Object.assign(
    { color: new THREE.Color(color), roughness: rough == null ? 0.75 : rough, metalness: 0, vertexColors: true }, opts || {}));
}
/* V3.3 頂點柔影：依表面法線烘入柔和明暗（左上前方亮、兩側/背面漸暗），
   圓柱/橢圓截面因此讀作圓潤量體而非平板積木；mult 為每頂點額外倍率（褶皺谷底）。 */
function shadeVertices(geo, strength, mult) {
  if (!geo.attributes.position || geo.attributes.color) return geo;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const st = strength == null ? 0.30 : strength;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const dot = nor.getX(i) * -0.36 + nor.getY(i) * 0.50 + nor.getZ(i) * 0.79;
    let c = 1 - st + st * (0.5 + 0.5 * clamp(dot, -1, 1));
    if (mult) c *= mult[i];
    colors[i * 3] = c; colors[i * 3 + 1] = c * 0.988; colors[i * 3 + 2] = c * 0.976;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}
function mesh(geo, mat, x, y, z) {
  shadeVertices(geo, 0.37);
  const ms = new THREE.Mesh(geo, mat);
  if (x !== undefined) ms.position.set(x, y, z);
  ms.castShadow = true; ms.receiveShadow = true;
  return ms;
}
function ellipsoid(mat, rx, ry, rz, x, y, z, seg) {
  const ms = mesh(new THREE.SphereGeometry(1, seg || 28, seg ? Math.round(seg * 0.75) : 21), mat, x, y, z);
  ms.scale.set(rx, ry, rz);
  return ms;
}
/* 兩點之間的錐形管（手臂/腿/袖子/褲管共用）；rA 在 a 端、rB 在 b 端 */
function tubeBetween(mat, a, b, rA, rB, seg) {
  const dir = V3(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = dir.length();
  const ms = mesh(new THREE.CylinderGeometry(rB, rA, len, seg || 20, 1, false), mat);
  ms.position.copy(a).add(b).multiplyScalar(0.5);
  ms.quaternion.setFromUnitVectors(V3(0, 1, 0), dir.normalize());
  return ms;
}
function capsuleBetween(mat, a, b, r) {
  const dir = V3(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = Math.max(0.01, dir.length() - r * 0.5);
  const ms = mesh(new THREE.CapsuleGeometry(r, len, 6, 16), mat);
  ms.position.copy(a).add(b).multiplyScalar(0.5);
  ms.quaternion.setFromUnitVectors(V3(0, 1, 0), dir.normalize());
  return ms;
}
/* 剖面半徑插值：stops=[[t,r],...]，smoothstep 過渡（肌肉曲線） */
function profileAt(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t <= stops[i + 1][0]) {
      const k = (t - stops[i][0]) / Math.max(1e-6, stops[i + 1][0] - stops[i][0]);
      return lerp(stops[i][1], stops[i + 1][1], k * k * (3 - 2 * k));
    }
  }
  return stops[stops.length - 1][1];
}
/* 沿曲線的變徑管：一體成形（手臂/腿/袖子/褲管），關節處無接縫環。
   pts 為中心線控制點，radiusAt(t) 給半徑；兩端自動收圓。zFlat 可壓扁前後。 */
function taperedTube(mat, pts, radiusAt, opts) {
  const o = opts || {};
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', o.tension == null ? 0.12 : o.tension);
  const segs = o.segs || 48, radial = o.radial || 28;
  const frames = curve.computeFrenetFrames(segs, false);
  const positions = [], uvs = [], indices = [], foldMult = [];
  const ring = (t, center, rScale) => {
    const i = Math.round(t * segs);
    const N = frames.normals[Math.min(segs, i)], B = frames.binormals[Math.min(segs, i)];
    const r0 = Math.max(0.004, radiusAt(t) * rScale);
    for (let j = 0; j <= radial; j++) {
      const a = j / radial * Math.PI * 2, sin = Math.sin(a), cos = Math.cos(a);
      const r = o.foldAmp ? r0 * (1 + o.foldAmp * Math.sin(a * (o.foldN || 7) + t * 4.0)) : r0;
      positions.push(
        center.x + r * (cos * N.x + sin * B.x),
        center.y + r * (cos * N.y + sin * B.y),
        center.z + r * (cos * N.z + sin * B.z) * (o.zFlat || 1));
      uvs.push(j / radial, t);
      foldMult.push(o.foldAmp
        ? 1 - Math.min(0.20, o.foldAmp * 2.4) * (0.5 - 0.5 * Math.sin(a * (o.foldN || 7) + t * 4.0)) : 1);
    }
  };
  const rings = [];
  if (o.capStart !== false) {   // 起端收圓
    const c0 = curve.getPoint(0), tan0 = curve.getTangent(0);
    rings.push([0, c0.clone().addScaledVector(tan0, -radiusAt(0) * 0.92), 0.10]);
    rings.push([0, c0.clone().addScaledVector(tan0, -radiusAt(0) * 0.55), 0.72]);
  }
  for (let i = 0; i <= segs; i++) rings.push([i / segs, curve.getPoint(i / segs), 1]);
  if (o.capEnd !== false) {     // 末端收圓
    const c1 = curve.getPoint(1), tan1 = curve.getTangent(1);
    rings.push([1, c1.clone().addScaledVector(tan1, radiusAt(1) * 0.55), 0.72]);
    rings.push([1, c1.clone().addScaledVector(tan1, radiusAt(1) * 0.92), 0.10]);
  }
  for (const [t, c, rs] of rings) ring(t, c, rs);
  const cols = radial + 1;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * cols + j, b = a + cols;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  shadeVertices(geo, 0.37, foldMult);
  return mesh(geo, mat);
}
/* 沿折線取點（袖長/褲長用）：t 為全長比例 */
function pointAlong(pts, t) {
  let total = 0; const lens = [];
  for (let i = 0; i < pts.length - 1; i++) { const l = pts[i].distanceTo(pts[i + 1]); lens.push(l); total += l; }
  let want = clamp(t, 0, 1) * total;
  for (let i = 0; i < lens.length; i++) {
    if (want <= lens[i]) return pts[i].clone().lerp(pts[i + 1], lens[i] ? want / lens[i] : 0);
    want -= lens[i];
  }
  return pts[pts.length - 1].clone();
}
/* 軀幹殼：同一剖面 + 半徑偏移，y0..y1；phiStart/Length 可做開襟（phi=0 為正面 +Z）。
   預設在胸高把正面往外推（bustBoost），保證衣物殼在胸前也比身體多出 >=.03，
   身體胸型因此可以做得很含蓄、不會穿出衣物。o.dip 讓上緣正面下挖成領口弧線。 */
/* 超橢圓截面係數：模型軀幹前片平、角落方，橢圓殼角落會被烘焙衣物穿出；
   p 越大越方（正面/側面中心不變、45° 角落外推約 12%）。 */
function superFactor(u, v, p) {
  const q = Math.pow(Math.abs(u), p) + Math.pow(Math.abs(v), p);
  return q > 1e-6 ? Math.min(1.18, Math.pow(q, -1 / p)) : 1;
}
function torsoShell(m, mat, y0, y1, off, opts) {
  const o = opts || {};
  if (m.isModel && o.organic !== false) return organicShell(m, mat, y0, y1, off, o);
  const steps = o.steps || 20, pts = [];
  for (let i = 0; i <= steps; i++) {
    const y = lerp(y0, y1, i / steps);
    let r = m.radiusAt(y) + off;
    if (o.rScale) r *= o.rScale(i / steps, y);
    if (o.flare) r += o.flare * Math.pow(1 - i / steps, 2);
    pts.push(new THREE.Vector2(Math.max(0.05, r), y));
  }
  const geo = new THREE.LatheGeometry(pts, o.seg || 48, o.phiStart || 0, o.phiLength || Math.PI * 2);
  const boost = o.bustBoost == null ? 0.055 : o.bustBoost;
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-4) continue;
    const front = Math.max(0, z / r);
    if (boost && front > 0) {
      const g = Math.exp(-Math.pow((y - (m.bustY - 0.03)) / 0.30, 2));
      pos.setZ(i, z + boost * g * front * front);
    }
    if (o.dip) {
      const t = clamp((y - (y1 - 0.38)) / 0.38, 0, 1);
      const k = t * t * Math.pow(front, 3);
      const ny = y - o.dip * k;
      pos.setY(i, ny);
      if (k > 0) {
        const targetR = m.radiusAt(ny) + off;
        const f = lerp(1, targetR / r, k);
        pos.setX(i, x * f);
        pos.setZ(i, pos.getZ(i) * f);
      }
    }
  }
  geo.computeVertexNormals();
  const ms = mesh(geo, mat);
  ms.scale.z = o.zScale || zOf(m);
  return ms;
}
/* V3.2.3 有機軀幹殼（模型模式）：橢圓偏軟截面（超橢圓 p=2.35，非方盒）、
   肩線斜坡（上緣兩側下斜至肩尖、斜方肌過渡）、雙胸丘、腰凹、腹/臀丘、脊柱 z 曲線。
   身體膚色殼與所有衣物共用同一殼，衣物因此跟著自然身形貼合。phi=0 為正面 +Z。 */
function organicShell(m, mat, y0, y1, off, o) {
  const seg = o.seg || 96, steps = o.steps || 40;
  const phiStart = o.phiStart || 0, phiLen = o.phiLength || Math.PI * 2;
  const closed = phiLen >= Math.PI * 2 - 1e-4;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const stops = (arr, y) => {
    if (y <= arr[0][0]) return arr[0][1];
    for (let i = 0; i < arr.length - 1; i++)
      if (y <= arr[i + 1][0]) return lerp(arr[i][1], arr[i + 1][1],
        smooth(arr[i][0], arr[i + 1][0], y));
    return arr[arr.length - 1][1];
  };
  const L = m.legShift || 0;
  const rzRatio = y => stops([[3.0, 0.71], [3.8, 0.72], [4.16, 0.66], [4.7, 0.68],
    [5.1, 0.70], [5.6, 0.67], [6.1, 0.82]], y - L);
  const centerZ = y => stops([[3.0, -0.02], [3.8, -0.03], [4.16, -0.04], [4.7, -0.015],
    [5.1, 0.0], [5.6, -0.02], [6.1, 0.0]], y - L);
  const slopeK = smooth(5.52 + L, 5.90 + L, y1) * (o.slopeScale == null ? 1 : o.slopeScale);  // 上緣接近頸部才做肩斜
  const moundK = o.bustMound == null ? 1 : o.bustMound;
  const positions = [], uvs = [], indices = [], foldShade = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, baseY = lerp(y0, y1, t);
    const topness = smooth(y1 - 1.05, y1, baseY);
    const botness = o.hemRaise ? clamp((y0 + 0.42 - baseY) / 0.42, 0, 1) : 0;
    const botK = clamp((y0 + 0.38 - baseY) / 0.38, 0, 1);
    for (let j = 0; j <= seg; j++) {
      const phi = phiStart + phiLen * j / seg;
      const sin = Math.sin(phi), cos = Math.cos(phi);
      const front = Math.max(0, cos), back = Math.max(0, -cos), side = Math.abs(sin);
      let y = baseY - topness * ((o.dip || 0) * Math.pow(front, 3)
        + slopeK * (0.34 * Math.pow(side, 2.1) + 0.09 * back * back));
      if (o.hemRaise) y += o.hemRaise * botness * botness
        * (Math.pow(side, 2.2) + 0.38 * back * back);   // 褲口弧線：兩側/後側上提
      if (o.hemWave) y += o.hemWave * botK * botK * Math.sin(phi * 7 + 0.8);  // 布料下襬波浪
      let rx = m.radiusAt(y) + off;
      if (o.rScale) rx *= o.rScale(t, y);
      if (o.flare) rx += o.flare * Math.pow(1 - t, 2);
      let fShade = 1;
      if (o.folds) {   // 垂直布褶：半徑正弦調變 + 谷底陰影（下襬較明顯）
        const fw = Math.sin(phi * o.folds[0] + 1.3);
        rx *= 1 + o.folds[1] * fw * (1.12 - 0.52 * t);
        fShade = 1 - Math.min(0.16, o.folds[1] * 3.2) * (0.5 - 0.5 * fw) * (1.05 - 0.45 * t);
      }
      foldShade.push(fShade);
      rx = Math.max(0.05, rx);
      const sf = superFactor(sin, cos, 2.02);   // V3.3 純橢圓截面，去方盒角
      const x = rx * sin * sf;
      let z = rx * rzRatio(y) * cos * sf + centerZ(y);
      if (front > 0.02 && moundK > 0) {                  // 雙胸丘（中央自然凹陷）
        z += moundK * (0.088 + off * 0.35) * Math.pow(front, 1.5)
          * Math.exp(-Math.pow((Math.abs(x) - 0.26) / 0.21, 2))
          * Math.exp(-Math.pow((y - (m.bustY - 0.06)) / 0.27, 2));
        z += 0.022 * front * front                        // 柔和腹部
          * Math.exp(-Math.pow((y - (4.48 + L)) / 0.30, 2))
          * clamp(1 - Math.pow(x / 0.42, 2), 0, 1);
      }
      if (back > 0.02) {                                 // 臀丘 + 肩胛
        z -= 0.078 * Math.pow(back, 1.5)
          * Math.exp(-Math.pow((Math.abs(x) - 0.27) / 0.22, 2))
          * Math.exp(-Math.pow((y - (m.hipY - 0.02)) / 0.30, 2));
        z -= 0.028 * back
          * Math.exp(-Math.pow((Math.abs(x) - 0.30) / 0.20, 2))
          * Math.exp(-Math.pow((y - (5.45 + L)) / 0.25, 2));
      }
      positions.push(x, y, z);
      uvs.push(j / seg * 3, t * 2);
    }
  }
  const cols = seg + 1;
  for (let i = 0; i < steps; i++) for (let j = 0; j < seg; j++) {
    const a = i * cols + j, b = a + cols;
    indices.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  shadeVertices(geo, 0.37, foldShade);
  return mesh(geo, mat);
}
/* 沿領口弧線的滾邊管（跟隨 dip 下挖，不是水平圓環） */
function necklineTrim(m, mat, yTop, off, dip, tubeR, slopeScale) {
  const pts = [];
  for (let i = 0; i < 40; i++) {
    const phi = i / 40 * Math.PI * 2, c = Math.cos(phi);
    const slopeK = (m.isModel ? clamp((yTop - (5.52 + (m.legShift || 0))) / 0.38, 0, 1) : 0) * (slopeScale == null ? 1 : slopeScale);
    const y = yTop - dip * Math.pow(Math.max(0, c), 3)
      - slopeK * (0.34 * Math.pow(Math.abs(Math.sin(phi)), 2.1)
        + 0.09 * Math.pow(Math.max(0, -c), 2));
    const r = m.radiusAt(y) + off - 0.006;   // 半徑依該點高度，貼著下挖後的殼邊
    const sf = m.isModel ? superFactor(Math.sin(phi), c, 2.02) : 1;
    pts.push(V3(r * Math.sin(phi) * sf, y + 0.004, r * c * sf * zOf(m)));
  }
  return mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts, true), 72, tubeR || 0.028, 10, true), mat);
}
/* 裙襬 lathe：剖面點 + 正弦褶皺位移（褶深往下襬漸增） */
function skirtShell(mat, yTop, yHem, rTop, rHem, folds, amp, zScale, powExp, zOff) {
  const steps = 26, pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;                                            // 0=腰 1=下襬
    // 較早外擴：腰下立刻越過臀寬，內搭/臀部不會從裙身側面穿出
    pts.push(new THREE.Vector2(lerp(rTop, rHem, Math.pow(t, powExp || 0.72)), lerp(yTop, yHem, t)));   // 自腰漸擴（早外擴越過臀、裙襬收窄不浮空）
  }
  pts.reverse();                                                    // lathe 由下而上
  const geo = new THREE.LatheGeometry(pts, 96);
  const pos = geo.attributes.position;
  const foldMult = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const phi = Math.atan2(x, z);
    const t = clamp((yTop - y) / Math.max(0.01, yTop - yHem), 0, 1);
    foldMult[i] = 1 - Math.min(0.18, amp * 3.4) * Math.pow(t, 0.8)
      * (0.5 - 0.5 * Math.sin(folds * phi + 0.6));
    const s = (1 + amp * Math.pow(t, 0.8) * Math.sin(folds * phi + 0.6)) * superFactor(Math.sin(phi), Math.cos(phi), 2.02);
    pos.setX(i, x * s); pos.setZ(i, z * s);
    pos.setY(i, y + 0.022 * Math.pow(t, 6) * Math.sin(phi * 7 + 0.8));   // 裙襬柔和波浪
  }
  geo.computeVertexNormals();
  shadeVertices(geo, 0.37, foldMult);
  const ms = mesh(geo, mat);
  ms.scale.z = zScale || 0.80;
  ms.position.z = zOff || 0;
  return ms;
}
/* 裙襬滾邊：沿褶皺起伏的閉合管（水平 torus 會被褶峰切成一段段的標籤） */
function skirtHemBand(mat, yHem, rHem, folds, amp, zScale, zOff) {
  const pts = [];
  for (let i = 0; i < 72; i++) {
    const phi = i / 72 * Math.PI * 2;
    const r = rHem * (1 + amp * Math.sin(folds * phi + 0.6)) * superFactor(Math.sin(phi), Math.cos(phi), 2.02) + 0.012;
    pts.push(V3(r * Math.sin(phi), yHem + 0.035 + 0.022 * Math.sin(phi * 7 + 0.8), r * Math.cos(phi) * (zScale || 0.80) + (zOff || 0)));
  }
  return mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts, true), 144, 0.022, 10, true), mat);
}
/* 環繞軀幹的帶子（腰帶/腰頭/領口）：torus 壓扁 z 對齊軀幹 */
function bodyBand(mat, y, radius, tube, zScale, arc) {
  const geo = new THREE.TorusGeometry(radius, tube, 12, 64, arc || Math.PI * 2);
  if (radius > 0.40 && !arc) {   // 軀幹帶跟隨超橢圓截面，角落不埋進殼裡
    const bp = geo.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const bx = bp.getX(i), by = bp.getY(i), br = Math.hypot(bx, by);
      if (br < 1e-4) continue;
      const sf = superFactor(bx / br, by / br, 2.05);
      bp.setX(i, bx * sf); bp.setY(i, by * sf);
    }
    geo.computeVertexNormals();
  }
  const ms = mesh(geo, mat, 0, y, 0);
  ms.rotation.x = Math.PI / 2;
  ms.scale.set(1, zScale || 0.74, 1);   // rotation 後 local y 對應世界 z
  return ms;
}
function bow(mat, s) {   // 蝴蝶結：兩片壓扁橢球 + 中心結
  const g = new THREE.Group();
  for (const side of [-1, 1]) {
    const wing = ellipsoid(mat, 0.13 * s, 0.085 * s, 0.045 * s, side * 0.12 * s, 0.02 * s, 0);
    wing.rotation.z = side * 0.35;
    g.add(wing);
  }
  g.add(ellipsoid(mat, 0.055 * s, 0.06 * s, 0.05 * s, 0, 0, 0.01 * s));
  return g;
}

/* ============================================================================
   臉部貼圖（1024 canvas 貼在頭部球體）
   UV 對應：Three SphereGeometry 正面 +Z 在 u=0.25 → 臉心 x=256。
   垂直：canvas y = theta/PI*1024，cos(theta)=(worldY-headCY)/headR.y。
   headCY=6.58, headR.y=.60（leg=100 時）：
     眉 6.72 → y≈446；眼 6.50 → y≈556；鼻尖 6.32 → y≈658；嘴 6.16 → y≈765。
   下巴附近 sin(theta)≈.71，貼圖會被垂直壓縮，嘴形刻意畫高約 1.35 倍補償。
   五官刻意畫大（遊戲感）：眼寬約臉寬 1/5，遠看也讀得到表情。
   ========================================================================== */
const FACE = { cx: 256, browY: 452, eyeY: 558, eyeDX: 72, noseY: 660, mouthY: 764, blushY: 644, blushDX: 114 };
/* 眼型 0..7：杏眼/圓眼/垂眼/銳利眼/笑眼/貓眼/大眼/細長眼 */
const EYE_STYLES = [
  { w: 68, h: 46, tilt: -0.06, lash: 7, wing: 7, iris: 0.72 },
  { w: 64, h: 54, tilt: 0, lash: 7, wing: 3, iris: 0.76 },
  { w: 68, h: 42, tilt: 0.14, lash: 6.5, wing: 0, iris: 0.68 },
  { w: 71, h: 38, tilt: -0.16, lash: 8, wing: 12, iris: 0.64 },
  { w: 68, h: 35, tilt: -0.04, lash: 7, wing: 5, iris: 0.70 },
  { w: 70, h: 45, tilt: -0.20, lash: 8, wing: 15, iris: 0.70 },
  { w: 74, h: 59, tilt: -0.03, lash: 8, wing: 8, iris: 0.80 },
  { w: 74, h: 32, tilt: -0.08, lash: 6.5, wing: 9, iris: 0.61 },
];
/* 表情 0..15：溫柔微笑/開心大笑/甜笑/眨眼/害羞/驚訝/嘟嘴/冷酷/想睡/生氣/難過/飛吻/吐舌/心動/壞笑/平靜 */
function drawFace(ctx, d) {
  const S = 1024, { cx } = FACE;
  ctx.fillStyle = d.skin; ctx.fillRect(0, 0, S, S);
  // 臉側與下巴的柔和陰影（讓球面有立體感，背面略深）
  let g = ctx.createLinearGradient(0, 0, S, 0);
  g.addColorStop(0, 'rgba(120,70,50,.20)'); g.addColorStop(0.16, 'rgba(120,70,50,.05)');
  g.addColorStop(0.25, 'rgba(255,255,255,.06)'); g.addColorStop(0.36, 'rgba(120,70,50,.05)');
  g.addColorStop(0.55, 'rgba(120,70,50,.16)'); g.addColorStop(0.75, 'rgba(120,70,50,.22)');
  g.addColorStop(1, 'rgba(120,70,50,.20)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  g = ctx.createLinearGradient(0, 300, 0, 1024);
  g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.75, 'rgba(150,90,60,.05)');
  g.addColorStop(1, 'rgba(150,90,60,.16)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  // 額頭/鼻樑/下巴高光
  const glow = (x, y, rx, ry, a) => {
    const rg = ctx.createRadialGradient(x, y, 2, x, y, rx);
    rg.addColorStop(0, `rgba(255,252,246,${a})`); rg.addColorStop(1, 'rgba(255,252,246,0)');
    ctx.save(); ctx.translate(x, y); ctx.scale(1, ry / rx); ctx.translate(-x, -y);
    ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, rx, 0, 7); ctx.fill(); ctx.restore();
  };
  const glossA = 0.10 + (clamp(d.skinGloss, 0, 100) / 100) * 0.22;
  glow(cx, 400, 90, 60, glossA); glow(cx, 614, 20, 66, glossA * 0.7); glow(cx, 838, 40, 26, glossA * 0.55);
  // 顴骨高光 + 臉頰下緣與下顎柔影（臉不再是平板貼圖）
  for (const sd of [-1, 1]) {
    glow(cx + sd * 104, 606, 52, 30, glossA * 0.85);
    const jg = ctx.createRadialGradient(cx + sd * 128, 724, 6, cx + sd * 128, 724, 96);
    jg.addColorStop(0, 'rgba(150,92,70,.13)'); jg.addColorStop(1, 'rgba(150,92,70,0)');
    ctx.save(); ctx.translate(cx + sd * 128, 724); ctx.scale(1, 0.78); ctx.translate(-(cx + sd * 128), -724);
    ctx.fillStyle = jg; ctx.beginPath(); ctx.arc(cx + sd * 128, 724, 96, 0, 7); ctx.fill(); ctx.restore();
  }
  // 眼窩柔影
  for (const sd of [-1, 1]) {
    const og = ctx.createRadialGradient(cx + sd * FACE.eyeDX, 540, 6, cx + sd * FACE.eyeDX, 540, 62);
    og.addColorStop(0, 'rgba(160,105,88,.10)'); og.addColorStop(1, 'rgba(160,105,88,0)');
    ctx.fillStyle = og; ctx.beginPath(); ctx.arc(cx + sd * FACE.eyeDX, 540, 62, 0, 7); ctx.fill();
  }

  const expr = clamp(d.expr | 0, 0, 15);
  /* ---- 腮紅 0..5：無/淡粉/蜜桃/玫瑰/曬傷妝/雀斑 ---- */
  const blushCols = [null, '#f4a9b8', '#f6a58e', '#e87f9a', '#ef9a8a', null];
  const blushA = [0, 0.34, 0.44, 0.52, 0.42, 0][clamp(d.blush, 0, 5)] * (expr === 4 ? 1.4 : 1);
  if (blushCols[d.blush] && blushA > 0) {
    for (const s of [-1, 1]) {
      const bx = cx + s * FACE.blushDX, by = FACE.blushY + (d.blush === 2 ? 14 : 0);
      const rg = ctx.createRadialGradient(bx, by, 4, bx, by, 76);
      rg.addColorStop(0, rgba(blushCols[d.blush], Math.min(0.82, blushA)));
      rg.addColorStop(1, rgba(blushCols[d.blush], 0));
      ctx.save(); ctx.translate(bx, by); ctx.scale(1, 0.62); ctx.translate(-bx, -by);
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(bx, by, 76, 0, 7); ctx.fill(); ctx.restore();
    }
    if (d.blush === 4) {  // 曬傷妝：橫過鼻樑
      const rg = ctx.createRadialGradient(cx, 640, 4, cx, 640, 90);
      rg.addColorStop(0, rgba('#ef9a8a', 0.30)); rg.addColorStop(1, rgba('#ef9a8a', 0));
      ctx.save(); ctx.translate(cx, 640); ctx.scale(1, 0.30); ctx.translate(-cx, -640);
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(cx, 640, 90, 0, 7); ctx.fill(); ctx.restore();
    }
  }
  if (d.blush === 5) {    // 雀斑
    ctx.fillStyle = 'rgba(166,106,72,.55)';
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 46; i++) {
      const x = cx + (rnd() - 0.5) * 230, y = 622 + rnd() * 52 - Math.abs(x - cx) * 0.10;
      ctx.beginPath(); ctx.arc(x, y, 1.6 + rnd() * 1.8, 0, 7); ctx.fill();
    }
  }
  if (expr === 4 && !blushCols[d.blush]) {  // 害羞但沒選腮紅時補一點
    for (const s of [-1, 1]) {
      const bx = cx + s * FACE.blushDX;
      const rg = ctx.createRadialGradient(bx, FACE.blushY, 4, bx, FACE.blushY, 54);
      rg.addColorStop(0, 'rgba(244,140,160,.45)'); rg.addColorStop(1, 'rgba(244,140,160,0)');
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(bx, FACE.blushY, 54, 0, 7); ctx.fill();
    }
  }

  /* ---- 眉毛 0..5：自然/平眉/彎月/英氣/細眉/無辜 ---- */
  const browStyles = [
    { lift: 13, thick: 10, len: 66, droop: 5 }, { lift: 5, thick: 11, len: 68, droop: 1 },
    { lift: 20, thick: 8.5, len: 66, droop: 10 }, { lift: 10, thick: 12.5, len: 70, droop: -3 },
    { lift: 15, thick: 6, len: 62, droop: 8 }, { lift: 16, thick: 8.5, len: 60, droop: 15 },
  ];
  const bs = browStyles[clamp(d.brow, 0, 5)];
  const browCol = shade(d.hairColor, -95);
  let browLift = 0, browAngle = 0;
  if (expr === 5) browLift = -14;                 // 驚訝抬眉
  if (expr === 9) { browLift = 8; browAngle = 0.38; }   // 生氣壓眉
  if (expr === 10) { browLift = -6; browAngle = -0.30; } // 難過八字眉
  if (expr === 7) browLift = 5;                   // 冷酷
  ctx.strokeStyle = rgba(browCol, 0.88); ctx.lineCap = 'round';
  for (const s of [-1, 1]) {
    const bx = cx + s * FACE.eyeDX, by = FACE.browY + browLift;
    ctx.lineWidth = bs.thick;
    ctx.beginPath();
    ctx.moveTo(bx - s * bs.len * 0.42, by + bs.droop * 0.4 + s * s * browAngle * 10);
    ctx.quadraticCurveTo(bx, by - bs.lift, bx + s * bs.len * 0.58, by + bs.droop - browAngle * 14);
    ctx.stroke();
    ctx.lineWidth = bs.thick * 0.45;              // 眉尾收細
    ctx.beginPath();
    ctx.moveTo(bx + s * bs.len * 0.30, by - bs.lift * 0.45 + bs.droop * 0.4);
    ctx.quadraticCurveTo(bx + s * bs.len * 0.55, by + bs.droop * 0.7 - browAngle * 12,
      bx + s * bs.len * 0.72, by + bs.droop + 3 - browAngle * 16);
    ctx.stroke();
  }

  /* ---- 眼睛 ---- */
  const es = EYE_STYLES[clamp(d.eye, 0, 7)];
  const drawEye = (s, mode) => {   // mode: open|closed|happy|half|heart
    const ex = cx + s * FACE.eyeDX, ey = FACE.eyeY;
    ctx.save(); ctx.translate(ex, ey); ctx.scale(s, 1); ctx.rotate(es.tilt);  // local +x = 眼尾方向
    // 眼影
    const sg = ctx.createRadialGradient(0, -es.h * 0.7, 4, 0, -es.h * 0.7, es.w * 0.85);
    sg.addColorStop(0, 'rgba(214,150,160,.20)'); sg.addColorStop(1, 'rgba(214,150,160,0)');
    ctx.fillStyle = sg; ctx.beginPath(); ctx.ellipse(0, -es.h * 0.55, es.w * 0.8, es.h * 0.75, 0, 0, 7); ctx.fill();
    if (mode === 'closed' || mode === 'happy') {
      ctx.strokeStyle = '#3a2a2e'; ctx.lineWidth = es.lash; ctx.lineCap = 'round';
      ctx.beginPath();
      if (mode === 'happy') { ctx.moveTo(-es.w * 0.48, 4); ctx.quadraticCurveTo(0, -es.h * 0.85, es.w * 0.48, 4); }
      else { ctx.moveTo(-es.w * 0.48, -3); ctx.quadraticCurveTo(0, es.h * 0.42, es.w * 0.48, -3); }
      ctx.stroke();
      // 下睫毛小點
      ctx.lineWidth = 2.4;
      for (const fx of [-0.3, 0, 0.3]) {
        ctx.beginPath(); ctx.moveTo(es.w * fx, es.h * 0.30);
        ctx.lineTo(es.w * fx + 2, es.h * 0.30 + 6); ctx.stroke();
      }
      ctx.restore(); return;
    }
    const openH = mode === 'half' ? es.h * 0.52 : es.h;
    // 眼白（杏仁形）
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.52, 0);
    ctx.quadraticCurveTo(-es.w * 0.18, -openH * 0.72, es.w * 0.16, -openH * 0.62);
    ctx.quadraticCurveTo(es.w * 0.44, -openH * 0.42, es.w * 0.52, -openH * 0.05);
    ctx.quadraticCurveTo(es.w * 0.30, openH * 0.52, -es.w * 0.05, openH * 0.55);
    ctx.quadraticCurveTo(-es.w * 0.38, openH * 0.48, -es.w * 0.52, 0);
    ctx.closePath();
    ctx.fillStyle = '#fffdf8'; ctx.fill();
    ctx.save(); ctx.clip();
    // 虹膜
    const ir = openH * es.iris, ix = 1.5, iy = -openH * 0.06;
    const ig = ctx.createRadialGradient(ix, iy - ir * 0.3, ir * 0.15, ix, iy, ir);
    ig.addColorStop(0, shade(d.iris, 52)); ig.addColorStop(0.55, d.iris); ig.addColorStop(1, shade(d.iris, -58));
    ctx.fillStyle = ig; ctx.beginPath(); ctx.arc(ix, iy, ir, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(40,24,20,.55)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(ix, iy, ir - 1, 0, 7); ctx.stroke();
    // 虹膜放射紋
    ctx.strokeStyle = rgba(shade(d.iris, -34), 0.35); ctx.lineWidth = 1.6;
    for (let k = 0; k < 14; k++) {
      const a = k / 14 * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(ix + Math.cos(a) * ir * 0.48, iy + Math.sin(a) * ir * 0.48);
      ctx.lineTo(ix + Math.cos(a) * ir * 0.92, iy + Math.sin(a) * ir * 0.92);
      ctx.stroke();
    }
    if (mode === 'heart') {   // 心動：粉色愛心瞳孔
      ctx.fillStyle = '#ef6f9c';
      const hx = ix, hy = iy + ir * 0.08, hs = ir * 0.52;
      ctx.beginPath();
      ctx.moveTo(hx, hy + hs * 0.85);
      ctx.bezierCurveTo(hx - hs * 1.25, hy - hs * 0.15, hx - hs * 0.55, hy - hs * 1.05, hx, hy - hs * 0.35);
      ctx.bezierCurveTo(hx + hs * 0.55, hy - hs * 1.05, hx + hs * 1.25, hy - hs * 0.15, hx, hy + hs * 0.85);
      ctx.fill();
    } else {
      ctx.fillStyle = '#241a1c'; ctx.beginPath(); ctx.arc(ix, iy, ir * 0.46, 0, 7); ctx.fill();
    }
    // 高光
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.beginPath(); ctx.arc(ix - ir * 0.34, iy - ir * 0.38, ir * 0.24, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.65)';
    ctx.beginPath(); ctx.arc(ix + ir * 0.38, iy + ir * 0.34, ir * 0.13, 0, 7); ctx.fill();
    // 上眼瞼陰影
    const lg = ctx.createLinearGradient(0, -openH * 0.75, 0, openH * 0.1);
    lg.addColorStop(0, 'rgba(90,50,45,.28)'); lg.addColorStop(1, 'rgba(90,50,45,0)');
    ctx.fillStyle = lg; ctx.fillRect(-es.w * 0.6, -openH * 0.8, es.w * 1.2, openH * 0.95);
    ctx.restore();
    // 上睫毛線 + 眼尾
    ctx.strokeStyle = '#33242a'; ctx.lineCap = 'round'; ctx.lineWidth = es.lash;
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.52, 0);
    ctx.quadraticCurveTo(-es.w * 0.15, -openH * 0.78, es.w * 0.18, -openH * 0.66);
    ctx.quadraticCurveTo(es.w * 0.46, -openH * 0.46, es.w * 0.52 + es.wing, -openH * 0.16 - es.wing * 0.35);
    ctx.stroke();
    // 上睫毛尖刺（外側三根）
    ctx.strokeStyle = '#2e2026'; ctx.lineWidth = 4;
    for (const fx of [0.05, 0.20, 0.35, 0.48]) {
      ctx.beginPath();
      ctx.moveTo(es.w * fx, -openH * (0.70 - fx * 0.38));
      ctx.lineTo(es.w * fx + 6, -openH * (0.70 - fx * 0.38) - 12);
      ctx.stroke();
    }
    // 雙眼皮摺線
    ctx.strokeStyle = 'rgba(120,72,64,.50)'; ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.40, -openH * 0.82);
    ctx.quadraticCurveTo(0, -openH * 1.18, es.w * 0.42, -openH * 0.84);
    ctx.stroke();
    // 下眼線 + 下睫毛
    ctx.strokeStyle = 'rgba(120,72,64,.45)'; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.34, openH * 0.52);
    ctx.quadraticCurveTo(es.w * 0.05, openH * 0.74, es.w * 0.40, openH * 0.34);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(51,36,42,.75)'; ctx.lineWidth = 2.8;
    for (const fx of [-0.22, 0.02, 0.26]) {
      ctx.beginPath();
      ctx.moveTo(es.w * fx, openH * 0.60);
      ctx.lineTo(es.w * fx + 2, openH * 0.60 + 8);
      ctx.stroke();
    }
    ctx.restore();
  };
  let eyeL = 'open', eyeR = 'open';
  if (expr === 1) { eyeL = eyeR = 'happy'; }
  if (expr === 3) eyeR = 'closed';                       // 眨眼（右眼）
  if (expr === 8) { eyeL = eyeR = 'half'; }
  if (expr === 13) { eyeL = eyeR = 'heart'; }
  if (expr === 11) eyeL = 'closed';                      // 飛吻閉一隻眼
  drawEye(-1, eyeL); drawEye(1, eyeR);

  /* ---- 鼻子 0..4：小巧/挺鼻/圓鼻/精緻/淡淡 ---- */
  const nose = clamp(d.nose, 0, 4);
  // 鼻子只用柔和陰影塑形（不用硬線、不用凸起幾何）
  const noseShade = (x, y, rx, ry, a) => {
    const rg = ctx.createRadialGradient(x, y, 2, x, y, rx);
    rg.addColorStop(0, `rgba(158,102,84,${a})`); rg.addColorStop(1, 'rgba(158,102,84,0)');
    ctx.save(); ctx.translate(x, y); ctx.scale(1, ry / rx); ctx.translate(-x, -y);
    ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, rx, 0, 7); ctx.fill(); ctx.restore();
  };
  if (nose !== 4) {
    noseShade(cx + 13, FACE.noseY - 26, 13, nose === 1 ? 46 : 34, nose === 1 ? 0.20 : 0.14);
    noseShade(cx - 13, FACE.noseY - 26, 13, nose === 1 ? 46 : 34, nose === 1 ? 0.13 : 0.09);
  }
  noseShade(cx, FACE.noseY + 9, 19, 8, 0.16);            // 鼻下影
  ctx.fillStyle = 'rgba(146,92,76,.42)';
  const nostrilDX = [8, 9, 11, 7, 8][nose];
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(cx + s * nostrilDX, FACE.noseY + 5, nose === 2 ? 4.0 : 3.0, 2.3, s * 0.4, 0, 7);
    ctx.fill();
    noseShade(cx + s * (nostrilDX + 7), FACE.noseY + 1, 8, 6, 0.12);   // 鼻翼
  }
  glow(cx, FACE.noseY - 10, 11, 9, glossA * 0.85);

  /* ---- 嘴巴（依表情；畫高補償球面壓縮） ---- */
  const lip = d.lip, lipDark = shade(lip, -46), my = FACE.mouthY;
  const lips = (w, open, smile) => {
    // 上唇（豐盈、唇峰明顯）
    const lg1 = ctx.createLinearGradient(0, my - 22, 0, my + 8);
    lg1.addColorStop(0, shade(lip, 14)); lg1.addColorStop(1, lip);
    ctx.fillStyle = lg1;
    ctx.beginPath();
    ctx.moveTo(cx - w, my + 1);
    ctx.quadraticCurveTo(cx - w * 0.52, my - 21 - smile * 2, cx - w * 0.17, my - 12);
    ctx.quadraticCurveTo(cx, my - 20, cx + w * 0.17, my - 12);
    ctx.quadraticCurveTo(cx + w * 0.52, my - 21 - smile * 2, cx + w, my + 1);
    ctx.quadraticCurveTo(cx + w * 0.5, my + 6 + open, cx, my + 7 + open);
    ctx.quadraticCurveTo(cx - w * 0.5, my + 6 + open, cx - w, my + 1);
    ctx.fill();
    // 下唇（更飽滿）
    const lg2 = ctx.createLinearGradient(0, my, 0, my + 48);
    lg2.addColorStop(0, shade(lip, 22)); lg2.addColorStop(0.55, lip); lg2.addColorStop(1, shade(lip, -12));
    ctx.fillStyle = lg2;
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.94, my + 4 + open * 0.6);
    ctx.quadraticCurveTo(cx - w * 0.4, my + 44 + open, cx, my + 46 + open);
    ctx.quadraticCurveTo(cx + w * 0.4, my + 44 + open, cx + w * 0.94, my + 4 + open * 0.6);
    ctx.quadraticCurveTo(cx, my + 16 + open * 0.7, cx - w * 0.94, my + 4 + open * 0.6);
    ctx.fill();
    // 唇線與高光
    ctx.strokeStyle = rgba(lipDark, 0.65); ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(cx - w, my);
    ctx.quadraticCurveTo(cx, my + 6 + open * 0.8, cx + w, my); ctx.stroke();
    glow(cx, my + 17 + open * 0.5, w * 0.42, 7, 0.35);
  };
  const openMouth = (w, h, tongue) => {
    ctx.fillStyle = '#8a4450';
    ctx.beginPath(); ctx.ellipse(cx, my + 6, w, h, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff8f2';   // 上排牙齒
    ctx.beginPath(); ctx.ellipse(cx, my + 6 - h * 0.62, w * 0.82, h * 0.34, 0, 0, Math.PI); ctx.fill();
    ctx.fillStyle = '#e88aa0';   // 舌頭
    ctx.beginPath(); ctx.ellipse(cx, my + 6 + h * 0.55, w * 0.62, h * 0.42, 0, Math.PI, 0); ctx.fill();
    ctx.strokeStyle = lip; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.ellipse(cx, my + 6, w + 3, h + 3, 0, 0, 7); ctx.stroke();
    if (tongue) {
      ctx.fillStyle = '#f096ac';
      ctx.beginPath();
      ctx.moveTo(cx - 13, my + 12); ctx.quadraticCurveTo(cx - 15, my + 46, cx, my + 50);
      ctx.quadraticCurveTo(cx + 15, my + 46, cx + 13, my + 12); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(190,90,115,.6)'; ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.moveTo(cx, my + 18); ctx.lineTo(cx, my + 42); ctx.stroke();
    }
  };
  switch (expr) {
    case 0: lips(50, 2, 1); break;                                   // 溫柔微笑
    case 1: openMouth(35, 30, false); break;                         // 開心大笑
    case 2: lips(35, 7, 2); break;                                   // 甜笑
    case 3: lips(37, 3, 1); break;                                   // 眨眼
    case 4: lips(25, 1, 0.5); break;                                 // 害羞小嘴
    case 5: openMouth(18, 24, false); break;                         // 驚訝 O
    case 6: {                                                        // 嘟嘴
      ctx.fillStyle = lip;
      ctx.beginPath(); ctx.ellipse(cx, my + 4, 22, 19, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = rgba(lipDark, 0.7); ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(cx, my + 4, 8, 6.5, 0, 0, 7); ctx.stroke();
      glow(cx - 5, my - 3, 8, 5, 0.4); break;
    }
    case 7: {                                                        // 冷酷：平直微抿
      ctx.strokeStyle = rgba(lipDark, 0.85); ctx.lineWidth = 5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 24, my + 4); ctx.quadraticCurveTo(cx, my + 1, cx + 24, my + 3); ctx.stroke();
      ctx.fillStyle = rgba(lip, 0.75);
      ctx.beginPath(); ctx.ellipse(cx, my + 11, 19, 6, 0, 0, 7); ctx.fill(); break;
    }
    case 8: openMouth(12, 13, false); break;                         // 想睡小哈欠
    case 9: case 10: {                                               // 生氣/難過：下彎
      ctx.strokeStyle = rgba(lipDark, 0.9); ctx.lineWidth = 5.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 22, my + 14);
      ctx.quadraticCurveTo(cx, my - 2, cx + 22, my + 14); ctx.stroke();
      ctx.fillStyle = rgba(lip, 0.8);
      ctx.beginPath(); ctx.ellipse(cx, my + 17, 17, 6, 0, 0, 7); ctx.fill(); break;
    }
    case 11: {                                                       // 飛吻：噘嘴愛心
      ctx.fillStyle = lip;
      ctx.beginPath(); ctx.ellipse(cx + 6, my + 3, 14, 12, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#ef6f9c';
      const hx = cx + 52, hy = my - 26, hs = 13;
      ctx.beginPath();
      ctx.moveTo(hx, hy + hs * 0.9);
      ctx.bezierCurveTo(hx - hs * 1.3, hy - hs * 0.1, hx - hs * 0.55, hy - hs * 1.1, hx, hy - hs * 0.35);
      ctx.bezierCurveTo(hx + hs * 0.55, hy - hs * 1.1, hx + hs * 1.3, hy - hs * 0.1, hx, hy + hs * 0.9);
      ctx.fill(); break;
    }
    case 12: openMouth(28, 21, true); break;                         // 吐舌
    case 13: openMouth(31, 25, false); break;                        // 心動
    case 14: {                                                       // 壞笑：不對稱上揚
      ctx.strokeStyle = rgba(lipDark, 0.9); ctx.lineWidth = 5.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 26, my + 8);
      ctx.quadraticCurveTo(cx + 4, my + 14, cx + 28, my - 6); ctx.stroke();
      ctx.fillStyle = rgba(lip, 0.85);
      ctx.beginPath(); ctx.ellipse(cx + 2, my + 13, 20, 6.5, -0.12, 0, 7); ctx.fill(); break;
    }
    default: lips(35, 0, 0.3); break;                                // 平靜
  }
}

/* 臉部貼圖快取（欄位不變就不重畫；Node 無 document 回傳 null） */
let faceTexCache = { key: '', tex: null };
function faceTexture(d) {
  if (!hasDocument) return null;
  const key = [d.skin, d.skinGloss, d.expr, d.eye, d.iris, d.brow, d.nose, d.lip, d.blush, d.hairColor].join('|');
  if (faceTexCache.key === key && faceTexCache.tex) return faceTexCache.tex;
  const cv = document.createElement('canvas'); cv.width = cv.height = 1024;
  drawFace(cv.getContext('2d'), d);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (faceTexCache.tex) faceTexCache.tex.dispose();
  faceTexCache = { key, tex };
  return tex;
}

/* ============================================================================
   布料貼圖：種子衣物程序化花紋；上傳照片 cover 裁進 512 canvas 當布料。
   hue 用 ctx.filter hue-rotate（不支援的瀏覽器自動略過），tint 疊色。
   以 item id+hue+tint+img 長度快取；材質用 clone 設定 repeat，clone 隨重建釋放。
   ========================================================================== */
const fabricCache = new Map();   // key -> THREE.CanvasTexture（本體，不直接掛材質）
const fabricClones = new Map();  // key -> Set<clone>（照片非同步載入完成時通知 clone 更新）
function drawSeedFabric(ctx, kind, base, S) {
  ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
  const dark = shade(base, -34), light = shade(base, 30);
  let seed = 13; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  if (kind === 'dress' || kind === 'dress2') {          // 碎花小圓點
    for (let i = 0; i < 130; i++) {
      const x = rnd() * S, y = rnd() * S, r = 4 + rnd() * 7;
      ctx.fillStyle = i % 3 ? 'rgba(255,255,255,.75)' : rgba(light, 0.9);
      for (let p = 0; p < 5; p++) {
        const a = p / 5 * Math.PI * 2;
        ctx.beginPath(); ctx.arc(x + Math.cos(a) * r * 0.75, y + Math.sin(a) * r * 0.75, r * 0.55, 0, 7); ctx.fill();
      }
      ctx.fillStyle = '#f7d774'; ctx.beginPath(); ctx.arc(x, y, r * 0.34, 0, 7); ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    for (let i = 0; i < 60; i++) { ctx.beginPath(); ctx.arc(rnd() * S, rnd() * S, 2.2, 0, 7); ctx.fill(); }
  } else if (kind === 'knit') {                          // 粉色針織直紋
    for (let x = 0; x < S; x += 18) {
      ctx.fillStyle = 'rgba(255,255,255,.30)'; ctx.fillRect(x, 0, 6, S);
      ctx.fillStyle = rgba(dark, 0.35); ctx.fillRect(x + 11, 0, 4, S);
    }
    ctx.fillStyle = 'rgba(255,240,245,.85)';
    for (let i = 0; i < 8; i++) {                        // 小星星
      const x = 40 + rnd() * (S - 80), y = 40 + rnd() * (S - 80);
      ctx.beginPath();
      for (let p = 0; p < 10; p++) {
        const a = p / 10 * Math.PI * 2 - Math.PI / 2, r = p % 2 ? 5 : 12;
        ctx[p ? 'lineTo' : 'moveTo'](x + Math.cos(a) * r, y + Math.sin(a) * r);
      }
      ctx.closePath(); ctx.fill();
    }
  } else if (kind === 'sweater') {                       // V3.3 淺藍寬鬆毛衣：細針織+柔和垂墜陰影
    for (let x = 0; x < S; x += 7) {
      ctx.fillStyle = 'rgba(255,255,255,.11)'; ctx.fillRect(x, 0, 2.4, S);
      ctx.fillStyle = rgba(dark, 0.11); ctx.fillRect(x + 4, 0, 2, S);
    }
    for (let y = 0; y < S; y += 9) {
      ctx.fillStyle = 'rgba(90,120,150,.10)'; ctx.fillRect(0, y, S, 2);
    }
    for (let i = 0; i < 2200; i++) {                     // 毛絨感噪點
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.13)' : 'rgba(80,110,140,.11)';
      ctx.fillRect(rnd() * S, rnd() * S, 3, 1.6);
    }
    for (let x = 0; x < S; x += 86) {                    // 垂墜摺影
      const g = ctx.createLinearGradient(x, 0, x + 86, 0);
      g.addColorStop(0, 'rgba(70,100,130,.045)'); g.addColorStop(0.5, 'rgba(255,255,255,.02)');
      g.addColorStop(1, 'rgba(70,100,130,.045)');
      ctx.fillStyle = g; ctx.fillRect(x, 0, 86, S);
    }
  } else if (kind === 'longskirt') {                    // V3.3 淺灰長裙：細織紋+垂直柔褶
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.14)' : 'rgba(90,90,95,.12)';
      ctx.fillRect(rnd() * S, rnd() * S, 3, 1.6);
    }
    for (let x = 0; x < S; x += 64) {
      const g = ctx.createLinearGradient(x, 0, x + 64, 0);
      g.addColorStop(0, 'rgba(80,80,88,.20)'); g.addColorStop(0.45, 'rgba(255,255,255,.06)');
      g.addColorStop(1, 'rgba(80,80,88,.20)');
      ctx.fillStyle = g; ctx.fillRect(x, 0, 64, S);
    }
  } else if (kind === 'socks') {                        // V3.3 白襪：羅紋
    for (let x = 0; x < S; x += 12) {
      ctx.fillStyle = 'rgba(150,165,185,.50)'; ctx.fillRect(x, 0, 3.4, S);
      ctx.fillStyle = 'rgba(255,255,255,.7)'; ctx.fillRect(x + 5, 0, 3, S);
    }
  } else if (kind === 'jeans') {                         // 丹寧織紋 + 車線
    for (let i = -S; i < S; i += 7) {
      ctx.strokeStyle = i % 14 ? 'rgba(255,255,255,.10)' : 'rgba(20,40,80,.20)';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + S * 0.5, S); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(240,208,160,.85)'; ctx.lineWidth = 4; ctx.setLineDash([14, 9]);
    for (const x of [70, S - 70]) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, S); ctx.stroke(); }
    ctx.setLineDash([]);
  } else if (kind === 'skirt') {                         // 白色百褶陰影
    for (let x = 0; x < S; x += 42) {
      const g = ctx.createLinearGradient(x, 0, x + 42, 0);
      g.addColorStop(0, 'rgba(198,160,180,.45)'); g.addColorStop(0.45, 'rgba(255,255,255,0)');
      g.addColorStop(1, 'rgba(198,160,180,.45)');
      ctx.fillStyle = g; ctx.fillRect(x, 0, 42, S);
    }
  } else if (kind === 'blouse') {                        // 米白細格紋
    ctx.strokeStyle = 'rgba(210,185,160,.35)'; ctx.lineWidth = 2;
    for (let i = 0; i <= S; i += 36) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(S, i); ctx.stroke();
    }
  } else if (kind === 'coat') {                          // 駝色毛呢噪點
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,240,220,.13)' : 'rgba(90,60,35,.13)';
      ctx.fillRect(rnd() * S, rnd() * S, 3, 2);
    }
  } else if (kind === 'heels' || kind === 'bag') {      // 粉白柔光漸層
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, rgba(light, 0.55)); g.addColorStop(0.5, 'rgba(255,255,255,0)');
    g.addColorStop(1, rgba(dark, 0.35));
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  } else if (kind === 'headband') {                      // 珍珠金
    const g = ctx.createLinearGradient(0, 0, S, 0);
    g.addColorStop(0, rgba(dark, 0.5)); g.addColorStop(0.5, 'rgba(255,250,235,.65)');
    g.addColorStop(1, rgba(dark, 0.5));
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  } else {                                               // 一般衣物：柔和織紋
    for (let i = 0; i < 1500; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)';
      ctx.fillRect(rnd() * S, rnd() * S, 4, 2);
    }
  }
}
function fabricTexture(item, helpers) {
  if (!hasDocument || !item) return null;
  const hue = item.hue || 0, tint = item.tint || 0;
  const key = [item.id || item.name, hue, tint, item.tintColor || '',
    item.img ? item.img.length : 0].join('|');
  if (fabricCache.has(key)) return fabricCache.get(key);
  const S = 512, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const kind = helpers.itemKind(item), base = helpers.garmentBase(item);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  const paint = img => {
    ctx.save();
    try { if (hue && 'filter' in ctx) ctx.filter = `hue-rotate(${hue}deg)`; } catch (e) { /* 舊瀏覽器略過 */ }
    if (img) {   // 照片 cover 裁切當布料
      const sc = Math.max(S / img.width, S / img.height);
      const w = img.width * sc, h = img.height * sc;
      ctx.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
    } else if (kind) {
      drawSeedFabric(ctx, kind, base, S);
    } else {
      ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
      drawSeedFabric(ctx, null, base, S);
    }
    ctx.restore();
    if (tint > 0 && item.tintColor) {
      ctx.fillStyle = rgba(item.tintColor, clamp(tint, 0, 100) / 100 * 0.55);
      ctx.fillRect(0, 0, S, S);
    }
    tex.needsUpdate = true;
    const clones = fabricClones.get(key);
    if (clones) clones.forEach(c => { c.needsUpdate = true; });
  };
  if (item.img && !kind) {
    ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);    // 照片載入前先用底色
    const img = new Image();
    img.onload = () => { paint(img); requestRender(); };
    img.onerror = () => paint(null);
    img.src = item.img;
  } else {
    paint(null);
  }
  fabricCache.set(key, tex);
  if (fabricCache.size > 40) {                          // 簡單上限，避免無限成長
    const first = fabricCache.keys().next().value;
    if (first !== key) { fabricCache.get(first).dispose(); fabricCache.delete(first); }
  }
  return tex;
}
/* 衣物材質：有貼圖用 clone（repeat 各自設定、隨重建釋放），Node/無圖用純色 */
function fabricMat(item, helpers, opts) {
  const o = opts || {};
  const base = helpers.garmentBase(item);
  const tex = fabricTexture(item, helpers);
  const params = { roughness: o.roughness == null ? 0.86 : o.roughness, metalness: 0, vertexColors: true,
    side: o.doubleSide ? THREE.DoubleSide : THREE.FrontSide };
  if (tex) {
    const clone = tex.clone();
    const key = [item.id || item.name, item.hue || 0, item.tint || 0, item.tintColor || '',
      item.img ? item.img.length : 0].join('|');
    if (!fabricClones.has(key)) fabricClones.set(key, new Set());
    fabricClones.get(key).add(clone);
    clone.repeat.set(o.repeatX || 2, o.repeatY || 2);
    clone.needsUpdate = true;
    params.map = clone;
    params.color = new THREE.Color('#ffffff');
  } else {
    params.color = new THREE.Color(base);
  }
  const mat = new THREE.MeshStandardMaterial(params);
  mat.userData.ownMap = !!tex;      // dispose 時連 clone 一起釋放（本體在快取）
  return mat;
}
function solidMat(color, rough, doubleSide) {
  return stdMat(color, rough == null ? 0.8 : rough,
    doubleSide ? { side: THREE.DoubleSide } : null);
}
/* 羅紋材質（毛衣下襬/袖口/領口）：直向條紋貼圖，快取依顏色 */
let ribTexCache = { key: '', tex: null };
function ribMat(color) {
  if (!hasDocument) return solidMat(color, 0.9, true);
  if (ribTexCache.key !== color || !ribTexCache.tex) {
    const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = color; ctx.fillRect(0, 0, S, S);
    for (let x = 0; x < S; x += 16) {
      ctx.fillStyle = rgba(shade(color, -46), 0.55); ctx.fillRect(x, 0, 5, S);
      ctx.fillStyle = rgba(shade(color, 34), 0.5); ctx.fillRect(x + 8, 0, 4, S);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(10, 1);
    tex.anisotropy = 4;
    if (ribTexCache.tex) ribTexCache.tex.dispose();
    ribTexCache = { key: color, tex };
  }
  const mat = new THREE.MeshStandardMaterial({ map: ribTexCache.tex, roughness: 0.92,
    metalness: 0, side: THREE.DoubleSide, vertexColors: true });
  mat.userData.cachedMap = true;
  return mat;
}

/* ============================================================================
   身體：平滑著色網格。頭（下巴收窄）、頸、軀幹 lathe、肩/臂/手、腿/腳、耳朵。
   永遠穿一層素色內搭（小可愛+內褲殼），脫衣也不是裸體，衣物自然蓋在上面。
   ========================================================================== */
function buildBody(m) {
  const d = m.doll, g = new THREE.Group();
  const gloss = clamp(d.skinGloss, 0, 100) / 100;
  const skin = skinMat(d);        // V3.3 膚色漸層貼圖+頂點柔影
  skin.userData.shared = true;
  const skinShadow = stdMat(shade(d.skin, -14), 0.8);

  /* ---- 頭：球體 + 下巴/下顎收窄 ---- */
  const headGeo = new THREE.SphereGeometry(1, 48, 36);
  {
    const pos = headGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const t = clamp((-y - 0.10) / 0.80, 0, 1);           // 臉頰以下漸收，平滑下顎曲線
      x *= 1 - 0.17 * Math.pow(t, 1.7);
      x *= 1 + 0.028 * Math.exp(-Math.pow((y + 0.28) / 0.26, 2));   // 顴骨微隆
      z *= 1 - 0.10 * t * t;
      if (z > 0) z -= 0.045 * t * t;                       // 下巴微後收
      if (y < -0.86) y = -0.86 + (y + 0.86) * 0.72;        // 下巴底收圓，不尖角
      pos.setXYZ(i, x, y, z);
    }
    headGeo.computeVertexNormals();
  }
  const faceTex = faceTexture(d);
  const headMat = faceTex
    ? new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.62 - gloss * 0.34, metalness: 0 })
    : skin;
  if (faceTex) headMat.userData.cachedMap = true;          // 臉貼圖在快取，勿隨重建釋放
  const head = mesh(headGeo, headMat, 0, m.headCY, 0);
  head.scale.set(m.headR.x, m.headR.y, m.headR.z);
  g.add(head);
  // 鼻子只用貼圖柔影塑形，不加凸起幾何（避免插銷感）

  /* ---- 耳朵：精靈耳（壓扁長錐）/ 人耳（壓扁橢球），大小/位置/旋轉可調 ---- */
  const earScale = 0.62 + clamp(d.earSize, 0, 100) / 100 * 0.85;
  const earY = m.headCY + 0.02 + (clamp(d.earPos, 0, 100) - 50) * 0.0045;
  const earTilt = (clamp(d.earRot, 0, 100) - 50) * 0.007;
  for (const s of [-1, 1]) {
    if (d.elf) {
      // 修長精靈耳：由髮側斜上伸出，根部寬、耳尖細，微後彎
      const len = 0.66 * earScale;
      const tiltA = 0.62 + earTilt;                        // 與水平夾角（斜上）
      const base = V3(s * m.headR.x * 0.80, earY - 0.06, -0.04);
      const dir = V3(s * Math.cos(tiltA), Math.sin(tiltA), -0.10).normalize();
      const mid = base.clone().addScaledVector(dir, len * 0.52); mid.z -= 0.03;
      const tip = base.clone().addScaledVector(dir, len); tip.z -= 0.09;
      const ear = taperedTube(skin, [base, mid, tip],
        t => profileAt([[0, 0.105 * earScale], [0.35, 0.088 * earScale],
          [0.72, 0.052 * earScale], [1, 0.010]], t),
        { segs: 26, radial: 16, zFlat: 0.48, capStart: false });
      g.add(ear);
      const iBase = base.clone(); iBase.z += 0.045; iBase.y += 0.015;
      const iMid = mid.clone(); iMid.z += 0.038;
      const iTip = base.clone().addScaledVector(dir, len * 0.78); iTip.z -= 0.01;
      g.add(taperedTube(skinShadow, [iBase, iMid, iTip],
        t => profileAt([[0, 0.052 * earScale], [0.6, 0.034 * earScale], [1, 0.006]], t),
        { segs: 20, radial: 12, zFlat: 0.4, capStart: false }));
    } else {
      const ear = ellipsoid(skin, 0.055 * earScale, 0.115 * earScale, 0.085 * earScale,
        s * m.headR.x * 0.96, earY, -0.01);
      ear.rotation.z = -s * (0.10 + earTilt);
      g.add(ear);
    }
  }

  /* ---- 頸（短而粗）+ 斜方肌肩線（頭-頸-肩自然連接） ---- */
  const neck = mesh(new THREE.CylinderGeometry(0.152, 0.196, 0.46, 24), skin,
    0, m.neckBaseY + 0.10, 0.01);
  g.add(neck);
  g.add(ellipsoid(skin, 0.20, 0.13, 0.19, 0, m.neckBaseY + 0.20, 0.0));   // 頸根圓潤
  const trap = ellipsoid(skin, m.shoulderX * 0.66, 0.13, 0.27, 0, m.shoulderY + 0.005, -0.05);
  g.add(trap);
  for (const s of [-1, 1]) {   // 斜方肌斜坡：頸側 → 肩頂（埋入軀幹，只露平滑斜面）
    const slope = ellipsoid(skin, m.shoulderX * 0.44, 0.09, 0.21,
      s * m.shoulderX * 0.50, m.shoulderY + 0.03, -0.07);
    slope.rotation.z = -s * 0.32;
    g.add(slope);
  }

  /* ---- 軀幹 lathe（胸-腰-臀）+ 胸型 ---- */
  const torsoPts = [];
  for (let i = 0; i <= 28; i++) {
    const y = lerp(m.hipY - 0.36, m.neckBaseY + 0.10, i / 28);
    torsoPts.push(new THREE.Vector2(Math.max(0.06, m.radiusAt(y)), y));
  }
  const torso = mesh(new THREE.LatheGeometry(torsoPts, 48), skin);
  torso.scale.z = m.torsoZ;
  g.add(torso);
  // 胸型：含蓄且完全在衣物殼內（殼有 bustBoost 正面外推，間隙 >=.03，不穿出）
  for (const s of [-1, 1]) {
    const bf = Math.pow(m.slimF, 0.9);
    const bust = ellipsoid(skin, 0.190 * Math.sqrt(m.slimF), 0.195, 0.142 * bf,
      s * 0.220 * Math.sqrt(m.slimF), m.bustY - 0.07, 0.192 * bf);
    g.add(bust);
  }
  // 臀部圓潤
  const hips = ellipsoid(skin, m.hipR * 0.98, 0.34, m.hipR * 0.72, 0, m.hipY - 0.08, -0.03);
  g.add(hips);

  /* ---- 手臂：一體變徑管（三角肌→上臂→肘→前臂肌腹→腕）+ 有手指的手 ---- */
  for (const s of [-1, 1]) {
    const sh = V3(s * m.arm.shoulder.x, m.arm.shoulder.y, 0);
    const el = V3(s * m.arm.elbow.x, m.arm.elbow.y, m.arm.elbow.z);
    const wr = V3(s * m.arm.wrist.x, m.arm.wrist.y, m.arm.wrist.z);
    const delt = ellipsoid(skin, 0.146 * Math.sqrt(m.slimF), 0.190, 0.146, sh.x - s * 0.015, sh.y + 0.01, 0);
    delt.rotation.z = s * 0.18;
    g.add(delt);
    const upperMid = sh.clone().lerp(el, 0.42); upperMid.x += s * 0.012;
    const foreMid = el.clone().lerp(wr, 0.30); foreMid.z += 0.012;
    const u = m.armR.upper, f = m.armR.fore;
    g.add(taperedTube(skin, [sh, upperMid, el, foreMid, wr],
      t => profileAt([[0, u * 1.02], [0.20, u], [0.44, u * 0.82], [0.52, u * 0.74],
        [0.63, f * 1.04], [0.82, f * 0.84], [1, f * 0.62]], t),
      { segs: 52, radial: 28, capStart: true }));
    // 手掌（壓扁、指根寬）+ 四指 + 拇指
    const handDir = wr.clone().sub(el).normalize();
    const side = V3(-handDir.y, handDir.x, 0).normalize();   // 手掌橫向（近似）
    if (side.x * s < 0) side.negate();
    const palmC = wr.clone().addScaledVector(handDir, 0.13);
    const palm = ellipsoid(skin, 0.080, 0.145, 0.038, palmC.x, palmC.y, palmC.z + 0.008);
    palm.quaternion.setFromUnitVectors(V3(0, 1, 0), handDir.clone().negate());
    g.add(palm);
    const fingerBase = wr.clone().addScaledVector(handDir, 0.245);
    const fingerLens = [0.150, 0.175, 0.165, 0.125];
    for (let i = 0; i < 4; i++) {
      const off = (i - 1.5) * 0.037;
      const a = fingerBase.clone().addScaledVector(side, off);
      const b = a.clone().addScaledVector(handDir, fingerLens[i])
        .addScaledVector(side, off * 0.16);
      b.z += 0.012;
      g.add(taperedTube(skin, [a, b],
        t => profileAt([[0, 0.0185], [0.7, 0.0165], [1, 0.009]], t),
        { segs: 10, radial: 10, capStart: false }));
    }
    const thumbA = wr.clone().addScaledVector(handDir, 0.10)
      .addScaledVector(side, -s * 0.055); thumbA.z += 0.035;
    const thumbB = thumbA.clone().addScaledVector(handDir, 0.13)
      .addScaledVector(side, -s * 0.035); thumbB.z += 0.030;
    g.add(taperedTube(skin, [thumbA, thumbB],
      t => profileAt([[0, 0.024], [1, 0.012]], t), { segs: 10, radial: 10, capStart: false }));
  }

  /* ---- 腿：一體變徑管（大腿→膝→小腿肚→踝）+ 有腳趾的腳 ---- */
  for (const s of [-1, 1]) {
    const hip = V3(s * m.leg.hip.x, m.leg.hip.y + 0.06, 0);
    const knee = V3(s * m.leg.knee.x, m.leg.knee.y, m.leg.knee.z);
    const ank = V3(s * m.leg.ankle.x, m.leg.ankle.y - 0.13, 0.01);
    const thighMid = hip.clone().lerp(knee, 0.45); thighMid.z += 0.012;
    const calf = knee.clone().lerp(ank, 0.30); calf.z -= 0.045;   // 小腿肚後隆
    const shin = knee.clone().lerp(ank, 0.68); shin.z -= 0.012;
    const th = m.legR.thigh, ca = m.legR.calf;
    g.add(taperedTube(skin, [hip, thighMid, knee, calf, shin, ank],
      t => profileAt([[0, th * 1.0], [0.22, th * 0.94], [0.46, th * 0.70], [0.52, th * 0.64],
        [0.62, ca * 1.02], [0.80, ca * 0.72], [1, 0.096]], t),
      { segs: 56, radial: 22, capStart: false }));
    // 腳：球體塑形（前掌寬、腳趾端收窄、足弓微凹、底面壓平）
    const footGeo = new THREE.SphereGeometry(1, 30, 22);
    {
      const pos = footGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const front = clamp((z - 0.15) / 0.85, 0, 1);
        x *= 1 - 0.34 * front * front;                        // 腳趾端收窄
        if (y < -0.55) y = -0.55 + (y + 0.55) * 0.30;         // 腳底壓平
        if (y > 0) y *= 1 - 0.30 * front;                     // 腳背向趾端漸低
        pos.setXYZ(i, x, y, z);
      }
      footGeo.computeVertexNormals();
    }
    const foot = mesh(footGeo, skin, ank.x, 0.084, 0.145);
    foot.scale.set(0.112, 0.080, 0.405);
    g.add(foot);
    g.add(ellipsoid(skin, 0.096, 0.098, 0.110, ank.x, 0.104, -0.145));   // 腳跟
    for (let i = 0; i < 4; i++) {   // 腳趾（大拇指在內側較大）
      const inner = s > 0 ? i : 3 - i;
      const tr = 0.026 - inner * 0.004;
      g.add(ellipsoid(skin, tr, tr * 0.75, tr * 1.6,
        ank.x + (i - 1.5) * 0.048, 0.048, 0.525 - inner * 0.018));
    }
  }

  /* ---- 素色內搭（永遠在，衣物蓋在上面；偏移小，裙/褲下不會穿出） ---- */
  const under = solidMat('#f7dfe4', 0.85, true);
  const camiTop = m.bustY + 0.32;
  g.add(torsoShell(m, under, m.waistY - 0.40, camiTop, 0.014, { dip: 0.13 }));
  g.add(necklineTrim(m, under, camiTop, 0.014, 0.13, 0.024));
  for (const s of [-1, 1]) {   // 肩帶：前胸 → 肩頂 → 後背（不是穿過身體的橫桿）
    const shTop = V3(s * 0.32, m.shoulderY + 0.16, 0.0);
    g.add(capsuleBetween(under, V3(s * 0.30, camiTop - 0.10, 0.33), shTop, 0.024));
    g.add(capsuleBetween(under, shTop, V3(s * 0.30, camiTop - 0.02, -0.33), 0.024));
  }
  const brief = torsoShell(m, under, m.hipY - 0.38, m.hipY + 0.30, 0.014, { bustBoost: 0 });
  g.add(brief);
  g.add(bodyBand(under, m.hipY + 0.30, m.radiusAt(m.hipY + 0.30) + 0.016, 0.026));
  return g;
}

/* ============================================================================
   頭髮：髮帽（球面片段，前緣在眉上）+ 瀏海 + 後髮量體 + 側髮束，16 種造型。
   SphereGeometry phi：0=-X、PI/2=+Z 正面、PI=+X、3PI/2=背面。
   髮帽 thetaLength 1.55 後仰 tilt .37 → 前緣 theta≈1.18（y≈7.02，眉 6.94 之上）、
   側緣 y≈6.83（精靈耳露出）、後緣 y≈6.48（後髮量體接續）。
   ========================================================================== */
/* 髮絲貼圖：直向雙色條紋（u 沿圓周），貼在髮帽/後髮/側髮上打破平板感 */
let hairTexCache = { key: '', tex: null };
function hairTexture(color) {
  if (!hasDocument) return null;
  if (hairTexCache.key === color && hairTexCache.tex) return hairTexCache.tex;
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const vg = ctx.createLinearGradient(0, 0, 0, S);    // 髮根略深、髮尾略亮
  vg.addColorStop(0, shade(color, -16)); vg.addColorStop(0.45, color);
  vg.addColorStop(1, shade(color, 14));
  ctx.fillStyle = vg; ctx.fillRect(0, 0, S, S);
  let seed = 29; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let x = 0; x < S; x += 2) {                     // 細髮絲
    const v = rnd();
    ctx.fillStyle = v < 0.42 ? rgba(shade(color, -40), 0.17 + rnd() * 0.19)
      : v < 0.78 ? rgba(shade(color, 30), 0.16 + rnd() * 0.20) : rgba(shade(color, -14), 0.14);
    ctx.fillRect(x, 0, 0.8 + rnd() * 1.6, S);
  }
  for (let i = 0; i < 30; i++) {                       // 成束柔和高光（帶波浪）
    ctx.strokeStyle = rgba(shade(color, 48), 0.09 + rnd() * 0.12);
    ctx.lineWidth = 2.5 + rnd() * 4;
    const x0 = rnd() * S;
    ctx.beginPath(); ctx.moveTo(x0, 0);
    ctx.bezierCurveTo(x0 + 6, S * 0.33, x0 - 6, S * 0.66, x0 + 3, S);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  tex.anisotropy = 4;
  if (hairTexCache.tex) hairTexCache.tex.dispose();
  hairTexCache = { key: color, tex };
  return tex;
}
let hairMats = null;   // buildHair 設定，helpers 取深/淺色做髮束分離
function hairMat(color, rough) {
  const tex = hairTexture(color);
  const mat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: rough == null ? 0.58 : rough, metalness: 0 })
    : stdMat(color, rough == null ? 0.58 : rough);
  if (tex) mat.userData.cachedMap = true;
  return mat;
}
/* 球面片段邊緣曲線化：依方位角調整 theta（髮際線/瀏海下緣不再是平直切口）。
   SphereGeometry: x=-cos(phi)sin(theta), y=cos(theta), z=sin(phi)sin(theta)，正面 phi=PI/2。 */
function sculptSphereEdge(geo, thetaStart, thetaLen, deltaFn) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const theta = Math.acos(clamp(y, -1, 1));
    const phi = Math.atan2(z, -x);
    const t = clamp((theta - thetaStart) / Math.max(1e-6, thetaLen), 0, 1);
    const edge = Math.pow(clamp((t - 0.45) / 0.55, 0, 1), 1.6);
    if (!edge) continue;
    const nt = theta + deltaFn(phi, t) * edge;
    const st = Math.sin(nt);
    pos.setXYZ(i, -Math.cos(phi) * st, Math.cos(nt), Math.sin(phi) * st);
  }
  geo.computeVertexNormals();
  return geo;
}
function hairCap(mat, m, thetaLen, tilt, rScale) {
  const tl = thetaLen || 1.58;
  const geo = new THREE.SphereGeometry(1, 48, 32, 0, Math.PI * 2, 0, tl);
  // 前緣略抬（瀏海覆蓋）、兩側耳前略垂、後緣垂下接後髮，邊緣帶小波浪
  sculptSphereEdge(geo, 0, tl, phi => {
    const front = Math.sin(phi);                       // 1=正面 -1=背面
    return -0.10 * Math.max(0, front) + 0.16 * Math.max(0, -front)
      + 0.05 * Math.abs(Math.cos(phi)) + 0.022 * Math.sin(phi * 7);
  });
  const ms = mesh(geo, mat, 0, m.headCY + 0.055, -0.035);
  const rs = rScale || 1.06;
  ms.scale.set(m.headR.x * rs + 0.008, m.headR.y * rs + 0.058, m.headR.z * rs + 0.012);
  ms.rotation.x = -(tilt == null ? 0.34 : tilt);
  return ms;
}
function bangs(mat, m, phiCenter, phiWidth, thetaStart, thetaLen, sweep) {
  const geo = new THREE.SphereGeometry(1, 44, 20,
    phiCenter - phiWidth / 2, phiWidth, thetaStart, thetaLen);
  // 下緣：中央較長、兩側收起，帶髮尖鋸齒；sweep 讓一側更長（側分）
  sculptSphereEdge(geo, thetaStart, thetaLen, phi => {
    let d = phi - phiCenter;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    const u = clamp(d / (phiWidth / 2), -1, 1);        // -1..1
    const teeth = 0.016 * (1 - Math.abs(((u * 5.5) % 1 + 1) % 1 * 2 - 1));
    return -0.17 * Math.pow(Math.abs(u), 1.7) + teeth + (sweep || 0) * u;
  });
  const ms = mesh(geo, mat, 0, m.headCY + 0.05, -0.005);
  ms.scale.set(m.headR.x * 1.075 + 0.016, m.headR.y * 1.075 + 0.026, m.headR.z * 1.075 + 0.016);
  return ms;
}
/* 後髮：寬而薄的量體（正面看得到垂在手臂內側、側面不是厚平板），
   底端收成尖尾，深色底層 + 表面髮束管做分離。topY 頂端、len 長度。 */
function backHair(mat, m, topY, len, widthScale, zOff) {
  const g = new THREE.Group();
  const ws = (widthScale || 1) * 1.02;
  const z0 = zOff == null ? -0.35 : zOff;
  const prof = [[0.30, 0], [0.43, 0.05], [0.53, 0.16], [0.575, 0.36],
    [0.59, 0.60], [0.565, 0.80], [0.47, 0.94], [0.30, 1.0]];   // 髮尾平齊圓潤，不尖尾
  const profR = t => {
    for (let i = 0; i < prof.length - 1; i++) {
      if (t <= prof[i + 1][1]) {
        const k = (t - prof[i][1]) / Math.max(1e-6, prof[i + 1][1] - prof[i][1]);
        return lerp(prof[i][0], prof[i + 1][0], k) * ws;
      }
    }
    return prof[prof.length - 1][0] * ws;
  };
  const panel = (pmat, wScale, zz, lScale) => {
    const pts = prof.map(([r, t]) =>
      new THREE.Vector2(Math.max(0.01, r * ws * wScale), topY - len * lScale + t * len * lScale));
    const geo = new THREE.LatheGeometry(pts, 44);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const t = clamp((y - (topY - len * lScale)) / (len * lScale), 0, 1);
      const phi = Math.atan2(x, z);
      const ripple = 1 + 0.034 * Math.sin(phi * 15 + 0.7) * (1 - t * 0.45);   // 髮束起伏
      let ny = y;
      if (t < 0.30) {   // 髮尾柔和波浪邊緣（中央略長）
        const cxr = clamp(1 - Math.pow(x / Math.max(0.2, 0.62 * ws), 2), 0, 1);
        ny = y - (0.07 * cxr + 0.018 * Math.sin(phi * 9)) * (1 - t / 0.30);
      }
      pos.setXYZ(i, x * ripple, ny, z * ripple);
    }
    geo.computeVertexNormals();
    const ms = mesh(geo, pmat, 0, 0, zz);
    ms.scale.z = 0.40;                                  // V3.3 圓潤量體：側面有厚度曲線
    return ms;
  };
  if (hairMats) g.add(panel(hairMats.dark, 1.05, z0 - 0.045, 0.985));  // 深色底層露邊
  g.add(panel(mat, 1, z0, 1));
  if (hairMats) {                                       // 表面髮束（淺/深交替）
    for (const fx of [-0.72, -0.44, -0.16, 0.14, 0.42, 0.70]) {
      const pts = [];
      for (let i = 0; i <= 6; i++) {
        const t = 0.97 - i / 6 * 0.88;                  // 由上而下
        const r = profR(t), x = fx * r * 0.92;
        const zz = z0 - Math.sqrt(Math.max(0.004, r * r - x * x)) * 0.40 - 0.012;
        pts.push(V3(x, topY - len + t * len, zz));
      }
      const strand = mesh(new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(pts), 20, 0.016, 7),
        fx % 0.3 > 0 ? hairMats.light : hairMats.dark);
      g.add(strand);
    }
  }
  return g;
}
/* 側髮束：細、壓扁、微外傾、尾端收尖；深色後束 + 淺色髮絲線分離（不是白柱子） */
function sideLock(mat, m, s, topY, len, r, z, flat) {
  const g = new THREE.Group();
  const rr = Math.min(0.115, (r || 0.09) * 1.02);
  const z0 = z == null ? 0.10 : z;
  const strand = (smat, xOff, zz, rad, lScale) => {
    const a = V3(s * (m.headR.x - 0.040 + xOff), topY + 0.06, zz);
    const b = V3(s * (m.headR.x - 0.006 + xOff), topY - len * lScale * 0.55, zz + 0.028);
    const c = V3(s * (m.headR.x + 0.008 + xOff), topY - len * lScale, zz + 0.045);
    return taperedTube(smat, [a, b, c],
      t => profileAt([[0, rad * 0.92], [0.30, rad], [0.72, rad * 0.82], [0.93, rad * 0.48], [1, rad * 0.16]], t),
      { segs: 34, radial: 20, zFlat: flat ? 0.52 : 0.62, capStart: true });
  };
  if (hairMats) g.add(strand(hairMats.dark, 0.014, z0 - 0.058, rr * 0.88, 0.95));
  g.add(strand(mat, 0, z0, rr, 1));
  if (hairMats) {   // 前緣淺色髮絲線
    const a = V3(s * (m.headR.x + 0.02), topY - 0.02, z0 + rr * 0.52);
    const b = V3(s * (m.headR.x + 0.055), topY - len * 0.9, z0 + rr * 0.52 + 0.03);
    g.add(capsuleBetween(hairMats.light, a, b, 0.013));
  }
  return g;
}
function buildHair(m) {
  const d = m.doll, g = new THREE.Group();
  const hair = hairMat(d.hairColor, 0.52);
  hair.userData.shared = true;
  const hairDark = hairMat(shade(d.hairColor, -34), 0.58);
  const hairLight = hairMat(shade(d.hairColor, 30), 0.48);
  hairMats = { main: hair, dark: hairDark, light: hairLight };
  const bowMat = solidMat('#f2a7c3', 0.7);
  const style = clamp(d.hair | 0, 0, 15);
  const topY = m.headCY + m.headR.y;                 // 頭頂
  const longLen = topY - (m.waistY - 0.25);          // 長髮到腰
  const addBangs = (kind) => {
    // 雙層瀏海：深色底層略長露邊 + 主層 + 垂下的分束髮尖（不再是平板切口）
    const conf = {
      straight: [Math.PI / 2, 1.95, 0.50, 0.90, 0],
      thick: [Math.PI / 2, 2.15, 0.46, 0.97, 0],
      side: [Math.PI / 2 + 0.40, 1.85, 0.50, 0.84, 0.16],
      wispy: [Math.PI / 2 - 0.28, 1.65, 0.54, 0.76, -0.08],
    }[kind];
    if (!conf) return;
    const [pc, pw, ts, tl, sw] = conf;
    const under = bangs(hairDark, m, pc, pw * 0.99, ts + 0.015, tl + 0.006, sw);  // 底層只露細邊，避免瀏海下緣出現深色邊線
    under.scale.multiplyScalar(0.988);
    g.add(under);
    g.add(bangs(hair, m, pc, pw, ts, tl, sw));
  };
  const addBow = (x, y, z, s, rz) => {
    const b = bow(bowMat, s || 1); b.position.set(x, y, z); if (rz) b.rotation.z = rz; g.add(b);
  };

  switch (style) {
    case 0: // 鉑金長直髮
      g.add(hairCap(hair, m)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.28, 1.85, 0.10));
      break;
    case 1: { // 浪漫大波浪
      g.add(hairCap(hair, m, 1.62, 0.36, 1.075)); addBangs('wispy');
      g.add(backHair(hair, m, topY + 0.08, longLen * 0.96, 1.28));
      for (const s of [-1, 1]) {
        for (let i = 0; i < 4; i++) {   // 側邊波浪捲
          const y = m.headCY + 0.18 - i * 0.42;
          g.add(ellipsoid(i % 2 ? hairDark : hair, 0.115, 0.19, 0.105, s * (m.headR.x + 0.055 + (i % 2) * 0.04), y, 0.08));
        }
        for (let i = 0; i < 3; i++) {   // 髮尾捲筒
          const curl = mesh(new THREE.TorusGeometry(0.13, 0.065, 10, 22), hairDark,
            s * (0.34 + i * 0.16), m.waistY - 0.18 - (i % 2) * 0.14, -0.34);
          curl.rotation.set(0.4, s * 0.5, 0.3);
          g.add(curl);
        }
      }
      break;
    }
    case 2: // 姬髮式：厚瀏海 + 齊平側髮
      g.add(hairCap(hair, m)); addBangs('thick');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.0));
      for (const s of [-1, 1]) {
        const lock = mesh(new THREE.CylinderGeometry(0.098, 0.108, 1.55, 18), hair,
          s * (m.headR.x + 0.03), m.headCY - 0.42, 0.17);
        lock.scale.z = 0.55;
        g.add(lock);
        g.add(ellipsoid(hairDark, 0.108, 0.06, 0.06, s * (m.headR.x + 0.03), m.headCY - 1.19, 0.17));
      }
      break;
    case 3: // 中分長髮：無瀏海，兩側前掃
      g.add(hairCap(hair, m, 1.50, 0.42)); 
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      for (const s of [-1, 1]) {
        g.add(capsuleBetween(hair,
          V3(s * 0.06, topY - 0.06, 0.36), V3(s * (m.headR.x + 0.02), m.headCY + 0.16, 0.22), 0.085));
        g.add(sideLock(hair, m, s, m.headCY + 0.22, 2.0, 0.105));
      }
      break;
    case 4: // 側分長髮
      g.add(hairCap(hair, m)); addBangs('side');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      g.add(sideLock(hair, m, -1, m.headCY + 0.28, 1.95, 0.10));
      g.add(sideLock(hair, m, 1, m.headCY + 0.28, 1.55, 0.09));
      break;
    case 5: // 及肩直髮（V3.3 原型：紅棕及肩、齊瀏海、髮尾垂到肩下）
      g.add(hairCap(hair, m, 1.64, 0.33, 1.035));
      { const layer = hairCap(hairDark, m, 1.52, 0.40, 1.055);   // 後層髮片增加量體層次
        layer.position.z -= 0.035; layer.position.y += 0.012; g.add(layer); }
      addBangs('thick');
      g.add(backHair(hair, m, topY + 0.05, topY - (m.shoulderY - 0.34), 0.84, -0.30));
      for (const s of [-1, 1]) {
        const temple = ellipsoid(hair, 0.095, 0.24, 0.10,
          s * (m.headR.x - 0.03), m.headCY + 0.16, 0.07);
        temple.rotation.z = s * 0.08;
        g.add(temple);   // 鬢角填補，髮帽與側髮連成一體
        g.add(sideLock(hair, m, s, m.headCY + 0.26, 1.45, 0.082, 0.13));
      }
      break;
    case 6: // 短鮑伯
      g.add(hairCap(hair, m, 1.70, 0.32)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.05, topY - (m.neckBaseY + 0.18), 0.76));
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.24, 0.78, 0.11));
      break;
    case 7: { // 高馬尾
      g.add(hairCap(hair, m, 1.52, 0.38)); addBangs('straight');
      const base = V3(0, topY + 0.02, -0.30);
      const pts = [base, V3(0, topY - 0.35, -0.62), V3(0, m.shoulderY + 0.15, -0.66),
        V3(0, m.waistY + 0.25, -0.58), V3(0, m.waistY - 0.35, -0.48)];
      for (let i = 0; i < pts.length - 1; i++)
        g.add(capsuleBetween(i % 2 ? hairDark : hair, pts[i], pts[i + 1], 0.138 - i * 0.020));
      addBow(0, topY + 0.06, -0.24, 1.15);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.26, 0.62, 0.07));
      break;
    }
    case 8: { // 低馬尾
      g.add(hairCap(hair, m, 1.60, 0.35)); addBangs('wispy');
      const pts = [V3(0, m.headCY - 0.34, -0.46), V3(0, m.shoulderY - 0.1, -0.60),
        V3(0, m.waistY + 0.3, -0.56), V3(0, m.waistY - 0.4, -0.46)];
      for (let i = 0; i < pts.length - 1; i++)
        g.add(capsuleBetween(i % 2 ? hairDark : hair, pts[i], pts[i + 1], 0.130 - i * 0.018));
      addBow(0, m.headCY - 0.28, -0.40, 1.05);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.26, 0.80, 0.075));
      break;
    }
    case 9: case 10: { // 雙馬尾 / 低雙馬尾
      const high = style === 9;
      g.add(hairCap(hair, m, high ? 1.52 : 1.60, 0.37)); addBangs('straight');
      if (!high) g.add(backHair(hair, m, topY + 0.04, topY - (m.neckBaseY + 0.1), 1.0));
      for (const s of [-1, 1]) {
        const baseY = high ? m.headCY + 0.34 : m.headCY - 0.22;
        const pts = [V3(s * 0.44, baseY, -0.06),
          V3(s * 0.72, baseY - 0.75, -0.10),
          V3(s * 0.78, m.waistY + 0.55, -0.06),
          V3(s * 0.72, m.waistY - 0.30, 0.0)];
        for (let i = 0; i < pts.length - 1; i++)
          g.add(capsuleBetween(i % 2 ? hairDark : hair, pts[i], pts[i + 1], 0.128 - i * 0.018));
        addBow(s * 0.47, baseY + 0.08, 0.02, 1.0, s * 0.3);
      }
      break;
    }
    case 11: case 12: { // 丸子頭 / 蓬鬆丸子
      const fluffy = style === 12;
      g.add(hairCap(hair, m, 1.56, 0.36)); addBangs(fluffy ? 'wispy' : 'straight');
      g.add(backHair(hair, m, topY + 0.03, topY - (m.neckBaseY + 0.22), 0.78));
      const bunR = fluffy ? 0.40 : 0.295;
      const bun = ellipsoid(hair, bunR, bunR * 0.88, bunR, 0, topY + bunR * 0.52, -0.10);
      g.add(bun);
      const wrap = mesh(new THREE.TorusGeometry(bunR * 0.72, 0.055, 10, 28), hairDark,
        0, topY + bunR * 0.30, -0.10);
      wrap.rotation.x = Math.PI / 2 - 0.35;
      g.add(wrap);
      if (fluffy) addBow(0.30, topY + 0.34, 0.10, 0.95, 0.4);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.26, 0.58, 0.065));
      break;
    }
    case 13: { // 麻花辮：球鏈垂到胸前
      g.add(hairCap(hair, m, 1.58, 0.36)); addBangs('side');
      g.add(backHair(hair, m, topY + 0.04, topY - (m.shoulderY + 0.05), 1.0));
      g.add(sideLock(hair, m, -1, m.headCY + 0.26, 0.85, 0.08));
      const start = V3(m.headR.x + 0.02, m.headCY + 0.10, 0.16);
      const end = V3(0.34, m.waistY + 0.05, 0.46);
      const n = 10;
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const p = start.clone().lerp(end, t);
        p.x += Math.sin(t * Math.PI) * 0.10 + (i % 2 ? 0.045 : -0.045);
        p.z += Math.sin(t * Math.PI * 0.9) * 0.10;
        const r = lerp(0.145, 0.085, t);
        const seg = ellipsoid(i % 2 ? hairDark : hair, r, r * 1.18, r * 0.9, p.x, p.y, p.z);
        seg.rotation.z = i % 2 ? 0.5 : -0.5;
        g.add(seg);
      }
      addBow(end.x, end.y - 0.10, end.z + 0.04, 0.9);
      break;
    }
    case 14: // 半扎髮：小丸子 + 長髮
      g.add(hairCap(hair, m)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      g.add(ellipsoid(hair, 0.215, 0.19, 0.215, 0, topY + 0.13, -0.12));
      addBow(0, topY + 0.02, 0.06, 0.9);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.28, 1.80, 0.095));
      break;
    default: { // 15 俏麗短髮（V3.2.3 層次髮束+柔和瀏海邊+後頸覆蓋，不露烘焙深色髮片）
      g.add(hairCap(hair, m, 1.66, 0.30, 1.02));
      g.add(bangs(hair, m, Math.PI / 2 + 0.55, 1.75, 0.48, 0.80, 0.14));
      g.add(backHair(hair, m, topY + 0.04, topY - (m.neckBaseY + 0.06), 0.76));
      // 兩側鬢角細束 + 後頸髮束（蓋住烘焙後頸深色塊，與短髮同色）
      for (const sgn of [-1, 1]) {
        g.add(taperedTube(hair,
          [V3(sgn * (m.headR.x + 0.01), m.headCY + 0.30, 0.16),
           V3(sgn * (m.headR.x + 0.045), m.headCY - 0.12, 0.14),
           V3(sgn * (m.headR.x + 0.02), m.headCY - 0.44, 0.10)],
          t => profileAt([[0, 0.048], [0.6, 0.040], [1, 0.012]], t),
          { segs: 18, radial: 12, zFlat: 0.55, capStart: false }));
      }
      for (let i = 0; i < 5; i++) {
        const fx = -0.24 + i * 0.12;
        g.add(taperedTube(i % 2 ? hairDark : hair,
          [V3(fx, m.headCY + 0.34, -0.40),
           V3(fx * 1.08, m.headCY - 0.18, -0.47),
           V3(fx * 0.92, m.neckBaseY + 0.14 - Math.abs(fx) * 0.25, -0.42)],
          t => profileAt([[0, 0.070], [0.6, 0.058], [1, 0.016]], t),
          { segs: 18, radial: 12, zFlat: 0.55, capStart: false }));
      }
      const nape = ellipsoid(hair, 0.34, 0.36, 0.17, 0.02, m.headCY - 0.28, -0.36);
      g.add(nape);
      break;
    }
  }
  return g;
}

/* ============================================================================
   衣物：全部用身體地標生成貼合網格（不是貼照片）。半徑偏移分層避免 z-fighting：
   內搭 .014 < 內衣褲 .034 < 下裝 .044 < 上裝/洋裝 .058 < 外搭 .095。
   ========================================================================== */
const LAYER = { under: 0.010, inner: 0.020, bottom: 0.026, top: 0.032, outer: 0.055 };
function sleeveLength(item, kind) {
  const name = (item && item.name) || '';
  if (/無袖|背心|吊帶/.test(name)) return 0;
  if (kind === 'knit' || kind === 'sweater' || /長袖|毛衣|針織|衛衣|襯衫/.test(name)) return 0.98;
  if (/短袖|T恤|短版/.test(name)) return 0.42;
  if (kind === 'blouse') return 0.72;
  return 0.68;   // 七分袖預設
}
/* 袖子：沿手臂折線的錐形管 + 肩蓋 + 袖口環；frac 為袖長比例 */
function buildSleeve(m, mat, s, frac, off, cuffMat, opts) {
  const o = opts || {};
  const g = new THREE.Group();
  const path = m.armPaths && m.armPaths[String(s)];   // GLB 模型：左右彎曲手臂各自路徑
  const sh = path ? path.shoulder.clone() : V3(s * m.arm.shoulder.x, m.arm.shoulder.y, 0);
  const el = path ? path.elbow.clone() : V3(s * m.arm.elbow.x, m.arm.elbow.y, m.arm.elbow.z);
  const wr = path ? path.wrist.clone() : V3(s * m.arm.wrist.x, m.arm.wrist.y, m.arm.wrist.z);
  const so = off * 0.62;   // 袖子偏移比軀幹小，肩蓋不要變成大球
  const cap = o.wide
    ? ellipsoid(mat, 0.248, 0.335, 0.255, sh.x + s * 0.030, sh.y - 0.19, sh.z)  // 落肩：袖山垂到上臂
    : m.isModel
    ? ellipsoid(mat, 0.195, 0.255, 0.195, sh.x + s * 0.035, sh.y - 0.12, sh.z - 0.01)
    : ellipsoid(mat, 0.156 + so, 0.192 + so, 0.156 + so, sh.x - s * 0.012, sh.y + 0.015, 0);
  cap.rotation.z = s * (o.wide ? 0.34 : 0.22);  // 三角肌斜坡，不是肩球
  g.add(cap);
  /* V3.2.3 雙臂垂放後袖子可沿整隻手臂到腕（長袖不再截斷在上臂） */
  if (frac <= 0) return g;
  const pts = [sh, el, wr];
  const end = pointAlong(pts, frac);
  // 模型模式袖管半徑全程大於烘焙寬鬆袖（上臂 .36/前臂 .32），肘部不收窄以免穿模
  const rAt = o.wide
    ? t => profileAt([[0, 0.272], [0.20, 0.260], [0.46, 0.224], [0.62, 0.208],
        [0.80, 0.182], [0.93, 0.148], [1, 0.134]], t)
    : m.isModel
    ? t => profileAt([[0, 0.208], [0.20, 0.192], [0.46, 0.163], [0.55, 0.153],
        [0.70, 0.157], [0.88, 0.134], [1, 0.114]], t) + so * 0.5
    : t => profileAt([[0, m.armR.upper * 1.04], [0.20, m.armR.upper],
        [0.44, m.armR.upper * 0.84], [0.52, m.armR.upper * 0.77],
        [0.63, m.armR.fore * 1.08], [0.82, m.armR.fore * 0.88], [1, m.armR.fore * 0.66]], t) + so;
  // 沿手臂中心線取樣控制點，一體變徑管（袖子跟著手臂肌肉曲線，無肘部接縫）
  const ctrl = [];
  const nCtrl = Math.max(3, Math.round(frac * 8));
  for (let i = 0; i <= nCtrl; i++) {
    const p = pointAlong(pts, frac * i / nCtrl);
    if (o.wide) p.x += s * 0.035 * Math.sin(Math.PI * i / nCtrl);   // 寬袖自然外膨垂墜
    if (o.wide && i === 0) { p.x -= s * 0.030; p.y -= 0.06; }        // 袖管起點藏進肩部量體
    ctrl.push(p);
  }
  g.add(taperedTube(mat, ctrl, t => rAt(t * frac),
    { segs: 48, radial: 28, capStart: false, capEnd: false,
      foldAmp: o.wide ? 0.048 : 0.016, foldN: 7 }));
  const dir = end.clone().sub(pointAlong(pts, Math.max(0, frac - 0.06))).normalize();
  const cuff = mesh(new THREE.TorusGeometry(rAt(frac) - 0.016, o.wide ? 0.040 : 0.024, 12, 30), cuffMat || mat,
    end.x, end.y, end.z);
  cuff.quaternion.setFromUnitVectors(V3(0, 0, 1), dir);
  g.add(cuff);
  return g;
}
function frontButtons(m, mat, yTop, yBot, n, off) {
  const g = new THREE.Group();
  for (let i = 0; i < n; i++) {
    const y = lerp(yTop, yBot, n === 1 ? 0 : i / (n - 1));
    const z = (m.radiusAt(y) + off) * zOf(m)
      + 0.040 * Math.exp(-Math.pow((y - (m.bustY - 0.03)) / 0.30, 2));   // 跟上殼的胸前外推
    g.add(ellipsoid(mat, 0.038, 0.038, 0.024, 0, y, z));
  }
  return g;
}

/* 公主線縫線：沿衣物剖面的縱向細管，給收腰剪裁的視覺線索（模型模式用） */
function garmentSeams(m, mat, y0, y1, off) {
  const g = new THREE.Group();
  for (const phi of [-0.62, 0.62, -2.25, 2.25]) {
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      const y = lerp(y0, y1, i / 10);
      const r = m.radiusAt(y) + off + 0.006;
      const sf = superFactor(Math.sin(phi), Math.cos(phi), 2.02);
      pts.push(V3(r * Math.sin(phi) * sf, y, r * Math.cos(phi) * sf * zOf(m)));
    }
    g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.012, 6), mat));
  }
  return g;
}
function buildTop(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -30), 0.8);
  if (kind === 'sweater' || /寬鬆毛衣|oversized/i.test(item.name || '')) {
    /* V3.3 原型寬鬆毛衣：落肩、寬身垂墜、寬長袖、羅紋領/下襬/袖口、下襬到臀 */
    const hemY = m.hipY - 0.02, topY = m.neckBaseY + 0.22, dip = 0.18;
    const off = LAYER.top + 0.102;
    g.add(torsoShell(m, mat, hemY, topY, off,
      { flare: 0.030, dip, bustMound: 0.18, folds: [13, 0.032], hemWave: 0.012,
        slopeScale: 0.42, steps: 44,
        rScale: t => 1 + 0.15 * Math.pow(clamp((t - 0.70) / 0.30, 0, 1), 1.6) }));  // 肩部加寬包住三角肌
    g.add(torsoShell(m, ribMat(shade(base, -10)), hemY - 0.015, hemY + 0.24, off + 0.010,
      { bustMound: 0.08, folds: [26, 0.008], hemWave: 0.012, steps: 14 }));   // 羅紋下襬
    g.add(necklineTrim(m, ribMat(shade(base, -10)), topY, off, dip, 0.044, 0.42));  // 羅紋圓領
    for (const s of [-1, 1]) {
      const yoke = ellipsoid(mat, 0.305, 0.205, 0.265,
        s * (m.isModel ? 0.50 : 0.52), m.shoulderY + 0.02, 0.01);   // 肩部垂墜量體，包住肩斜
      yoke.rotation.z = -s * 0.38;
      g.add(yoke);
      g.add(buildSleeve(m, mat, s, 0.985, off, ribMat(shade(base, -10)), { wide: true }));
    }
    return g;
  }
  const isKnit = kind === 'knit' || /針織|毛衣/.test(item.name || '');
  const hemY = /短版/.test(item.name || '') ? m.waistY + 0.08
    : isKnit ? m.waistY - 0.26 : m.waistY - 0.04;   // 襯衫紮進下裝，不露一圈白邊
  const topY = m.neckBaseY - 0.02;
  const dip = isKnit ? 0.10 : (m.isModel ? 0.38 : 0.30);   // 正面領口下挖成弧線，露出脖子/鎖骨
  g.add(torsoShell(m, mat, hemY, topY, LAYER.top, { flare: m.isModel ? 0.008 : 0.025, dip, bustBoost: m.isModel ? 0.055 : undefined }));
  if (m.isModel) g.add(garmentSeams(m, trim, hemY + 0.04, m.bustY + 0.18, LAYER.top));
  g.add(bodyBand(trim, hemY + 0.02, m.radiusAt(hemY) + LAYER.top + 0.002, 0.016, zOf(m)));
  g.add(necklineTrim(m, trim, topY, LAYER.top, dip, isKnit ? 0.040 : 0.021));
  const frac = sleeveLength(item, kind);
  for (const s of [-1, 1]) g.add(buildSleeve(m, mat, s, frac, LAYER.top, trim));
  if (kind === 'blouse' || /襯衫/.test(item.name || '')) {
    g.add(frontButtons(m, solidMat('#d9b48f', 0.45), m.bustY + 0.14, hemY + 0.16, 4, LAYER.top + 0.012));
  }
  return g;
}

function buildOuter(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -38), 0.85);
  const hemY = /短/.test(item.name || '') ? m.hipY - 0.15 : 2.30 + m.legShift * 0.4;
  const gap = 1.18;   // 正面開襟角度（phi=0 為 +Z）
  g.add(torsoShell(m, mat, hemY, m.neckBaseY - 0.01, LAYER.outer + (m.isModel ? 0.02 : 0),
    { phiStart: gap / 2, phiLength: Math.PI * 2 - gap, flare: m.isModel ? 0.13 : 0.10, seg: 56 }));
  for (const s of [-1, 1]) g.add(buildSleeve(m, mat, s, 0.97, LAYER.outer, trim));
  // 開襟邊（翻領感）：沿剖面的兩條管
  for (const s of [-1, 1]) {
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const y = lerp(m.shoulderY + 0.02, hemY + 0.05, i / 8);
      const r = m.radiusAt(y) + LAYER.outer + 0.015 + (y < m.waistY ? (m.waistY - y) * 0.03 : 0);
      const phi = s * gap / 2;
      const sf = m.isModel ? superFactor(Math.sin(phi), Math.cos(phi), 2.02) : 1;
      pts.push(V3(r * Math.sin(phi) * sf, y, r * Math.cos(phi) * sf * zOf(m)));
    }
    const edge = mesh(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(pts), 24, 0.028, 10), trim);
    g.add(edge);
    // 翻領小片
    const lapel = ellipsoid(trim, 0.10, 0.24, 0.030,
      s * (m.isModel ? 0.36 : 0.30), m.bustY + 0.34, (m.radiusAt(m.bustY + 0.3) + LAYER.outer) * (zOf(m) - 0.04));
    lapel.rotation.set(-0.15, s * 0.55, s * 0.28);
    g.add(lapel);
  }
  // 領口環（後半）+ 腰帶 + 鈕扣
  const collar = bodyBand(trim, m.neckBaseY + 0.01, m.isModel ? 0.27 : 0.26, 0.035, 0.82);
  g.add(collar);
  g.add(bodyBand(trim, m.waistY - 0.05, m.waistR + LAYER.outer + 0.004, 0.024, zOf(m)));
  const buckle = mesh(new THREE.TorusGeometry(0.085, 0.022, 8, 4), solidMat('#e8cf9a', 0.35),
    0, m.waistY - 0.05, (m.waistR + LAYER.outer + 0.05) * zOf(m));
  buckle.rotation.z = Math.PI / 4;
  g.add(buckle);
  g.add(frontButtons(m, solidMat(shade(base, -70), 0.5), m.bustY - 0.1, hemY + 0.45, 2, LAYER.outer - 0.28));
  return g;
}

function buildDress(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -36), 0.8);
  const name = item.name || '';
  const long = /長裙|長版|禮服/.test(name);
  const hemY = long ? 1.12 : (kind === 'dress2' ? 2.26 : 2.52) + m.legShift * 0.5;
  // 種子洋裝預設無袖吊帶；名字明寫袖子才給小蓋袖
  const strappy = !/長袖|短袖|泡泡袖|袖/.test(name);
  const bodiceTop = strappy ? m.bustY + (m.isModel ? 0.30 : 0.38) : m.neckBaseY - 0.04;
  const dip = strappy ? (m.isModel ? 0.30 : 0.15) : 0.24;   // 模型：領口弧線下挖，不再直線橫切
  g.add(torsoShell(m, mat, m.waistY - 0.06, bodiceTop, LAYER.top, { dip, bustBoost: m.isModel ? 0.055 : undefined }));
  if (m.isModel) g.add(garmentSeams(m, trim, m.waistY, m.bustY + 0.10, LAYER.top));
  g.add(necklineTrim(m, trim, bodiceTop, LAYER.top, dip, 0.024));
  if (strappy) {
    for (const s of [-1, 1]) {   // 吊帶：前胸領口 → 肩頂 → 後背
      const sx = m.isModel ? 0.29 : 0.28, sz = m.isModel ? 0.45 : 0.345;
      const shTop = V3(s * (m.isModel ? 0.37 : 0.30), m.shoulderY + (m.isModel ? 0.20 : 0.10), 0.02);
      g.add(capsuleBetween(trim, V3(s * sx, bodiceTop - 0.11, sz), shTop, 0.040));
      g.add(capsuleBetween(trim, shTop, V3(s * sx, bodiceTop - 0.02, -sz), 0.040));
    }
  } else {
    for (const s of [-1, 1]) g.add(buildSleeve(m, mat, s, 0.24, LAYER.top, trim));
  }
  // 裙身：褶皺外擴 lathe + 跟隨褶皺的裙襬滾邊
  const hemR = m.isModel ? (long ? 0.78 : 0.72) : (long ? 1.0 : 0.96);
  const skirtZ = m.isModel ? 0.74 : 0.80;
  g.add(skirtShell(mat, m.waistY + 0.04, hemY, m.waistR + LAYER.top + 0.02, hemR, 12, m.isModel ? 0.035 : 0.05, skirtZ));
  g.add(skirtHemBand(trim, hemY, hemR, 12, m.isModel ? 0.035 : 0.05, skirtZ));
  // 腰帶 + 正面蝴蝶結
  g.add(bodyBand(trim, m.waistY + 0.02, m.waistR + LAYER.top + 0.004, 0.020, zOf(m)));
  const b = bow(solidMat(shade(base, 26), 0.75), 1.25);
  b.position.set(0, m.waistY + 0.03, (m.waistR + LAYER.top + 0.06) * zOf(m));
  g.add(b);
  return g;
}

function buildBottom(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -32), 0.85);
  const name = item.name || '';
  const isSkirt = kind === 'skirt' || /裙/.test(name);
  if (isSkirt) {
    if (kind === 'longskirt' || /長裙/.test(name)) {
      /* V3.3 原型淺灰直筒長裙：到腳踝、柔和垂直褶、無蝴蝶結 */
      const hemY = 0.60, topY = m.waistY - 0.14;
      const hemR = (m.isModel ? 0.680 : 0.78) * Math.max(1, m.hipR / 0.588);  // 體型滑桿 refit
      const skirtZ = m.isModel ? 0.72 : 0.80;
      g.add(skirtShell(mat, topY, hemY, Math.max(m.waistR + 0.125, m.hipR * 0.99), hemR, 18, 0.030, 0.75, 0.55, -0.055));
      g.add(bodyBand(trim, topY + 0.02, Math.max(m.waistR + 0.030, m.hipR * 0.90), 0.018, zOf(m)));
      g.add(skirtHemBand(trim, hemY, hemR, 18, 0.030, 0.75, -0.055));
      // (裙襬滾邊 z 偏移由 skirtShell 本體承載，滾邊近似對齊)
      return g;
    }
    const hemY = /短裙|迷你/.test(name) ? m.hipY - 0.85 : m.kneeY + 0.28;
    const topY = m.waistY - 0.10;
    const hemR = m.isModel ? 0.72 : 0.90;
    const skirtZ = m.isModel ? 0.76 : 0.80;
    g.add(skirtShell(mat, topY, hemY, m.waistR + LAYER.bottom + 0.03, hemR, 14, 0.045, skirtZ));
    g.add(bodyBand(trim, topY + 0.02, m.waistR + LAYER.bottom + 0.004, 0.020, zOf(m)));
    g.add(skirtHemBand(trim, hemY, hemR, 14, 0.045, skirtZ));
    const b = bow(solidMat(shade(base, -18), 0.75), 0.95);
    b.position.set(0, topY + 0.02, (m.waistR + LAYER.bottom + 0.08) * zOf(m));
    g.add(b);
    return g;
  }
  // 褲子：臀殼 + 雙褲管（跟隨大腿-膝-踝）
  const short = /短褲|熱褲/.test(name);
  const cropped = /七分|九分/.test(name);
  g.add(torsoShell(m, mat, m.hipY - (m.isModel ? 0.58 : 0.36), m.waistY - 0.04, LAYER.bottom,
    m.isModel ? { bustMound: 0, hemRaise: 0.16, rScale: t => 0.93 + 0.07 * t } : undefined));
  g.add(bodyBand(trim, m.waistY - 0.08, m.waistR + LAYER.bottom + 0.002, 0.020, zOf(m)));
  g.add(ellipsoid(solidMat('#d9c48a', 0.4), 0.045, 0.045, 0.028,
    0, m.waistY - 0.08, (m.waistR + LAYER.bottom + 0.05) * zOf(m)));
  const hemT = short ? 0.34 : cropped ? 0.78 : 0.985;
  for (const s of [-1, 1]) {
    // 褲管中心對齊腿殼軸（local z，group 再 -0.08），膝/踝不後移被腿殼穿出
    const hip = V3(s * m.leg.hip.x, m.leg.hip.y + 0.12, m.isModel ? -0.08 : 0);
    const knee = V3(s * m.leg.knee.x, m.leg.knee.y, m.isModel ? -0.09 : m.leg.knee.z);
    const ank = V3(s * m.leg.ankle.x, m.ankleY + 0.02, m.isModel ? -0.10 : 0);
    const pts = [hip, knee, ank];
    const end = pointAlong(pts, hemT);
    const rAt = m.isModel
      ? t => profileAt([[0, 0.332], [0.25, 0.307], [0.50, 0.252], [0.80, 0.217], [1, 0.182]], t) * Math.sqrt(m.slimF || 1)
      : t => profileAt([[0, m.legR.thigh * 1.02], [0.22, m.legR.thigh * 0.97],
          [0.46, m.legR.thigh * 0.74], [0.52, m.legR.thigh * 0.68],
          [0.62, m.legR.calf * 1.10], [0.80, m.legR.calf * 0.82], [1, 0.132]], t) + LAYER.bottom;
    const ctrl = [];
    const nCtrl = Math.max(3, Math.round(hemT * 9));
    for (let i = 0; i <= nCtrl; i++) ctrl.push(pointAlong(pts, hemT * i / nCtrl));
    g.add(taperedTube(mat, ctrl, t => rAt(t * hemT),
      { segs: 44, radial: 22, capStart: false, capEnd: false, zFlat: m.isModel ? 0.98 : 1 }));
    const dir = end.clone().sub(pointAlong(pts, Math.max(0, hemT - 0.05))).normalize();
    const cuff = mesh(new THREE.TorusGeometry(rAt(hemT) - 0.006, 0.028, 10, 26), trim, end.x, end.y, end.z);
    if (m.isModel) cuff.scale.set(1, 1.0, 1);
    cuff.quaternion.setFromUnitVectors(V3(0, 0, 1), dir);
    g.add(cuff);
    if (m.isModel) {   // 褲管正面燙線，強調兩條分開的褲管
      const creasePts = ctrl.map((p, i) => V3(p.x, p.y, p.z + rAt(hemT * i / nCtrl) * 1.0 + 0.004));
      g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(creasePts), 24, 0.010, 6), trim));
    }
    if (kind === 'jeans') {   // 口袋弧線：貼著褲殼表面的深色細線（不要黃色垂環）
      const surfZ = (x, y) => {
        const r = m.radiusAt(y) + LAYER.bottom + 0.006;
        return Math.sqrt(Math.max(0.01, r * r - x * x)) * zOf(m);
      };
      const pocketPts = (m.isModel ? [[0.24, m.waistY - 0.17], [0.44, m.waistY - 0.26], [0.58, m.hipY + 0.30]]
        : [[0.17, m.waistY - 0.17], [0.34, m.waistY - 0.26], [0.45, m.hipY + 0.30]])
        .map(([x, y]) => V3(s * x, y, surfZ(x, y)));
      g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pocketPts), 12, 0.011, 8),
        solidMat(shade(base, -48), 0.8)));
    }
  }
  return g;
}

function buildInner(m, item, helpers) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -26), 0.8);
  if (m.isModel) {
    /* V3.2.3 胸衣：雙罩杯跟隨胸丘 + 下圍帶 + 肩帶越過肩斜到後背（不是粉色橫條） */
    g.add(torsoShell(m, mat, m.bustY - 0.36, m.bustY + 0.08, LAYER.inner,
      { dip: 0.05, bustMound: 0.85 }));
    for (const s of [-1, 1]) {
      const cup = ellipsoid(mat, 0.222, 0.172, 0.122, s * 0.252, m.bustY - 0.070, 0.362);
      cup.rotation.set(-0.14, s * 0.18, -s * 0.10);
      g.add(cup);
      const shTop = V3(s * 0.36, m.shoulderY + 0.19, 0.04);
      g.add(capsuleBetween(trim, V3(s * 0.30, m.bustY + 0.12, 0.475), shTop, 0.021));
      g.add(capsuleBetween(trim, shTop, V3(s * 0.30, m.bustY + 0.10, -0.40), 0.021));
    }
    g.add(bodyBand(trim, m.bustY - 0.35, m.radiusAt(m.bustY - 0.33) + LAYER.inner - 0.006, 0.015, zOf(m)));
    const b = bow(trim, 0.62);
    b.position.set(0, m.bustY - 0.10, 0.50);
    g.add(b);
    /* 內褲：跟隨臀曲線、褲口弧線沿大腿根上提（不是粉色方塊）+ 褲口滾邊 */
    const briefY0 = m.hipY - 0.52;
    g.add(torsoShell(m, mat, briefY0, m.hipY + 0.15, LAYER.inner,
      { bustMound: 0, hemRaise: 0.46, rScale: t => 0.945 + 0.055 * Math.pow(t, 0.55) }));
    g.add(bodyBand(trim, m.hipY + 0.16, m.radiusAt(m.hipY + 0.14) + LAYER.inner - 0.006, 0.014, zOf(m)));
    const hemPts = [];
    for (let i = 0; i < 56; i++) {
      const phi = i / 56 * Math.PI * 2, sin = Math.sin(phi), cos = Math.cos(phi);
      const y = briefY0 + 0.46 * (Math.pow(Math.abs(sin), 2.2) + 0.38 * Math.pow(Math.max(0, -cos), 2));
      const r = (m.radiusAt(y) + LAYER.inner) * (0.945 + 0.055 * Math.pow(clamp((y - briefY0) / 0.78, 0, 1), 0.55));
      const sf = superFactor(sin, cos, 2.02);
      hemPts.push(V3(r * sin * sf, y + 0.006, r * 0.68 * cos * sf - 0.03
        - (cos < 0 ? 0.07 * Math.pow(-cos, 1.5) * Math.exp(-Math.pow((Math.abs(r * sin) - 0.27) / 0.22, 2)) : 0)));
    }
    g.add(mesh(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(hemPts, true), 96, 0.016, 8, true), trim));
    return g;
  }
  // 胸衣：局部殼 + 罩杯 + 肩帶
  g.add(torsoShell(m, mat, m.bustY - 0.32, m.bustY + 0.30, LAYER.inner, { dip: 0.24, rScale: t => 0.985 + 0.015 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.5) }));
  for (const s of [-1, 1]) {
    const bf = Math.pow(m.slimF, 0.9);
    g.add(ellipsoid(mat, 0.205 * Math.sqrt(m.slimF), 0.215, 0.160 * bf,
      s * 0.228 * Math.sqrt(m.slimF), m.bustY - 0.03, 0.240 * bf));
    const shTop = V3(s * 0.30, m.shoulderY + 0.16, 0.0);
    g.add(capsuleBetween(trim, V3(s * 0.28, m.bustY + 0.13, 0.32), shTop, 0.023));
    g.add(capsuleBetween(trim, shTop, V3(s * 0.28, m.bustY + 0.18, -0.32), 0.023));
  }
  g.add(bodyBand(trim, m.bustY - 0.32, m.radiusAt(m.bustY - 0.30) + LAYER.inner - 0.010, 0.013, zOf(m)));
  const b = bow(trim, 0.7);
  b.position.set(0, m.bustY - 0.02, (m.bustR + LAYER.inner + 0.05) * zOf(m));
  g.add(b);
  g.add(torsoShell(m, mat, m.hipY - 0.66, m.hipY + 0.30, LAYER.inner,
    { rScale: t => 0.90 + 0.10 * Math.pow(t, 0.5) }));
  g.add(bodyBand(trim, m.hipY + 0.34, m.radiusAt(m.hipY + 0.32) + LAYER.inner - 0.008, 0.013, zOf(m)));
  return g;
}

function buildShoes(m, item, helpers, kind) {
  const g = new THREE.Group();
  if (kind === 'socks' || /襪/.test(item.name || '')) {
    /* V3.3 原型白襪+白拖鞋：羅紋襪筒包腳踝、襪面包腳、拖鞋底+鞋面帶 */
    const sockMat = fabricMat(item, helpers, { roughness: 0.92, repeatX: 3, repeatY: 1, doubleSide: true });
    const soleMat2 = solidMat('#dfe5ea', 0.75);
    for (const s of [-1, 1]) {
      const fx = s * m.leg.ankle.x, fz = m.isModel ? -0.10 : 0;
      g.add(taperedTube(sockMat,
        [V3(fx, 0.74, fz - 0.01), V3(fx, 0.44, fz), V3(fx, 0.16, fz)],
        t => profileAt([[0, 0.142], [0.5, 0.130], [1, 0.120]], t),
        { segs: 22, radial: 24, capStart: false, capEnd: false, foldAmp: 0.02, foldN: 12 }));
      const rim = mesh(new THREE.TorusGeometry(0.138, 0.020, 10, 28), sockMat, fx, 0.74, fz - 0.01);
      rim.rotation.x = Math.PI / 2;
      g.add(rim);
      const footZ = m.isModel ? 0.045 : 0.135;
      const sockFoot = ellipsoid(sockMat, 0.126, 0.092, 0.435, fx, 0.092, footZ + 0.02);
      g.add(sockFoot);
      const sole = ellipsoid(soleMat2, 0.130, 0.034, 0.445, fx, 0.030, footZ + 0.01);
      g.add(sole);
      const strap = ellipsoid(sockMat, 0.128, 0.075, 0.170, fx, 0.105, footZ + 0.20);
      g.add(strap);   // 拖鞋鞋面
    }
    return g;
  }
  const mat = fabricMat(item, helpers, { roughness: 0.55, repeatX: 1, repeatY: 1, doubleSide: true });
  const base = helpers.garmentBase(item);
  const soleMat = solidMat(shade(base, -52), 0.6);
  const name = item.name || '';
  const heels = kind === 'heels' || /高跟/.test(name);
  const boots = /靴/.test(name);
  for (const s of [-1, 1]) {
    const fx = s * m.leg.ankle.x;
    const shoe = new THREE.Group();
    shoe.position.x = fx;
    if (m.isModel) { shoe.scale.set(1.04, 1.0, 0.92); shoe.position.z = -0.01; }   // V3.2.3 依塑形腳長寬，不再巨型鞋
    if (boots) {
      const top = V3(0, m.kneeY - 0.18, 0.01), bot = V3(0, m.ankleY + 0.02, 0);
      shoe.add(taperedTube(mat, [top, bot.clone().lerp(top, 0.5), bot],
        t => profileAt([[0, m.legR.calf + 0.058], [0.45, m.legR.calf + 0.045], [1, 0.150]], t),
        { segs: 24, radial: 20, capStart: false, capEnd: false }));
      const rim = mesh(new THREE.TorusGeometry(m.legR.calf + 0.05, 0.035, 10, 26), soleMat, 0, top.y, 0.01);
      rim.rotation.x = Math.PI / 2;
      shoe.add(rim);
    }
    // 鞋身：側面輪廓擠出（鞋頭-鞋面-腳踝-鞋跟一體，側看是乾淨鞋型）
    const shoeProfile = (pts2, width, smat) => {
      const sh2 = new THREE.Shape();
      sh2.moveTo(pts2[0][0], pts2[0][1]);
      for (let i = 1; i < pts2.length - 1; i++) {
        const [x, y] = pts2[i], [nx, ny] = pts2[i + 1];
        sh2.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
      }
      sh2.lineTo(pts2[pts2.length - 1][0], pts2[pts2.length - 1][1]);
      const geo = new THREE.ExtrudeGeometry(sh2, {
        depth: width - 0.05, bevelEnabled: true, bevelThickness: 0.025,
        bevelSize: 0.022, bevelSegments: 3, curveSegments: 12,
      });
      geo.translate(0, 0, -(width - 0.05) / 2);
      const ms = mesh(geo, smat);
      ms.rotation.y = -Math.PI / 2;   // shape x 軸 → 世界 +Z（腳尖方向）
      return ms;
    };
    if (heels) {
      // 鞋面輪廓：尖頭低、鞋口在腳踝、後跟包覆
      shoe.add(shoeProfile([[0.50, 0.045], [0.47, 0.11], [0.30, 0.155], [0.10, 0.30],
        [-0.02, 0.40], [-0.13, 0.42], [-0.17, 0.30], [-0.16, 0.16], [-0.05, 0.10],
        [0.16, 0.045], [0.38, 0.035]], 0.20, mat));
      // 細高跟（後傾）+ 鞋底
      const heel = mesh(new THREE.CylinderGeometry(0.026, 0.038, 0.30, 12), soleMat, 0, 0.15, -0.135);
      heel.rotation.x = 0.10;
      shoe.add(heel);
      shoe.add(shoeProfile([[0.50, 0.012], [0.30, 0.02], [0.05, 0.075], [-0.14, 0.13],
        [-0.165, 0.09], [-0.05, 0.035], [0.20, 0.0], [0.44, 0.0]], 0.19, soleMat));
      if (!m.isModel) {
        const strap = mesh(new THREE.TorusGeometry(0.108, 0.022, 8, 24), mat, 0, m.ankleY + 0.05, 0.0);
        strap.rotation.x = Math.PI / 2 - 0.22;
        shoe.add(strap);
      }
    } else {
      shoe.add(shoeProfile([[0.51, 0.05], [0.48, 0.12], [0.32, 0.165], [0.12, 0.20],
        [-0.04, 0.24], [-0.15, 0.235], [-0.19, 0.14], [-0.18, 0.05], [0.0, 0.035],
        [0.34, 0.035]], 0.215, mat));
      shoe.add(shoeProfile([[0.52, 0.0], [0.52, 0.045], [0.2, 0.05], [-0.19, 0.045],
        [-0.19, 0.0]], 0.225, soleMat));
      if (/涼鞋/.test(name)) {
        const strap = mesh(new THREE.TorusGeometry(0.11, 0.022, 8, 24), mat, 0, 0.17, 0.20);
        strap.rotation.x = Math.PI / 2 - 0.5;
        shoe.add(strap);
      }
    }
    const b = bow(solidMat(shade(base, 34), 0.65), 0.48);
    b.position.set(0, heels ? 0.17 : 0.185, 0.42);
    b.rotation.x = -0.35;
    shoe.add(b);
    g.add(shoe);
  }
  return g;
}

function buildAccessory(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { roughness: 0.6, repeatX: 1, repeatY: 1 });
  const base = helpers.garmentBase(item);
  const name = item.name || '';
  if (kind === 'headband' || /髮箍|髮飾|頭飾/.test(name)) {
    const arc = Math.PI * 0.98;
    const band = mesh(new THREE.TorusGeometry(0.50, 0.034, 12, 44, arc), mat,
      m.isModel ? 0.14 : 0, m.headCY + 0.03, -0.01);
    band.rotation.z = (Math.PI - arc) / 2;
    band.rotation.x = -0.10;
    const hbPad = m.isModel ? 0.02 : 0.045;
    band.scale.set((m.headR.x + hbPad) / 0.50, (m.headR.y + (m.isModel ? 0.07 : 0.03)) / 0.50, 1);
    g.add(band);
    const pearl = solidMat('#fffaf2', 0.32);
    for (let i = 0; i < 11; i++) {
      const a = (Math.PI - arc) / 2 + arc * i / 10;
      g.add(ellipsoid(pearl, 0.046, 0.046, 0.046,
        (m.isModel ? 0.14 : 0) + Math.cos(a) * (m.headR.x + hbPad),
        m.headCY + 0.03 + Math.sin(a) * (m.headR.y + (m.isModel ? 0.07 : 0.03)), m.isModel ? 0.06 : 0.03));
    }
    const b = bow(solidMat('#f7c8d8', 0.65), 1.0);
    b.position.set(m.isModel ? 0.44 : 0.32, m.headCY + 0.50, m.isModel ? 0.30 : 0.16);
    b.rotation.z = 0.35;
    g.add(b);
    return g;
  }
  if (/項鍊|頸鏈|吊墜/.test(name)) {
    const gold = solidMat(base === '#c9b8c4' ? '#e8cf9a' : base, 0.3);
    const chain = mesh(new THREE.TorusGeometry(m.isModel ? 0.34 : 0.235, 0.018, 10, 40), gold,
      0, m.neckBaseY + 0.04, m.isModel ? 0.20 : 0.05);
    chain.rotation.x = Math.PI / 2 - 0.42;
    g.add(chain);
    g.add(ellipsoid(solidMat('#f2a7c3', 0.25), 0.055, 0.07, 0.04, 0,
      m.neckBaseY - (m.isModel ? 0.28 : 0.17), m.isModel ? 0.62 : 0.30));
    return g;
  }
  if (/耳環/.test(name)) {
    const gold = solidMat('#e8cf9a', 0.3);
    const earY = m.headCY + 0.02 + (clamp(m.doll.earPos, 0, 100) - 50) * 0.0045;
    for (const s of [-1, 1]) {
      const ex = s * (m.headR.x + (m.doll.elf ? 0.10 : 0.02));
      g.add(capsuleBetween(gold, V3(ex, earY - 0.04, 0), V3(ex, earY - 0.20, 0.01), 0.012));
      g.add(ellipsoid(solidMat('#f7c8d8', 0.3), 0.045, 0.06, 0.045, ex, earY - 0.27, 0.01));
    }
    return g;
  }
  // 預設：托特斜背包（圓角方盒 + 正面上翻蓋，垂在右臀外側、手不重疊）
  const trim = solidMat(shade(base, -30), 0.65);
  const bagX = m.hipR + (m.isModel ? 0.36 : 0.54), bagY = m.hipY - 0.50, bagZ = 0.04;
  const roundedBox = (w, h, depth, rad) => {
    const sh = new THREE.Shape(), x = -w / 2, y = -h / 2;
    sh.moveTo(x + rad, y);
    sh.lineTo(x + w - rad, y); sh.quadraticCurveTo(x + w, y, x + w, y + rad);
    sh.lineTo(x + w, y + h - rad); sh.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    sh.lineTo(x + rad, y + h); sh.quadraticCurveTo(x, y + h, x, y + h - rad);
    sh.lineTo(x, y + rad); sh.quadraticCurveTo(x, y, x + rad, y);
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: depth - 0.06, bevelEnabled: true, bevelThickness: 0.03,
      bevelSize: 0.03, bevelSegments: 3, curveSegments: 10,
    });
    geo.translate(0, 0, -depth / 2 + 0.03);
    return geo;
  };
  const body = mesh(roundedBox(0.56, 0.52, 0.24, 0.10), mat, bagX, bagY, bagZ);
  body.rotation.z = -0.05;
  g.add(body);
  const flap = mesh(roundedBox(0.52, 0.22, 0.07, 0.07),
    solidMat('#f2a7c3', 0.65), bagX, bagY + 0.16, bagZ + 0.125);
  flap.rotation.z = -0.05;
  g.add(flap);
  g.add(ellipsoid(solidMat('#e8cf9a', 0.3), 0.045, 0.045, 0.028, bagX, bagY + 0.06, bagZ + 0.17));
  const b = bow(solidMat('#f2a7c3', 0.65), 0.55);
  b.position.set(bagX - 0.17, bagY + 0.17, bagZ + 0.17);
  g.add(b);
  // 模型模式：肩帶走烘焙衛衣外側（z 約 .88），包垂在右臀外側、避開胸前手機與臉
  const strapPts = m.isModel
    ? [V3(-0.52, m.shoulderY + 0.14, 0.30), V3(-0.22, m.bustY + 0.02, 0.54),
       V3(0.28, m.waistY + 0.02, 0.52), V3(bagX - 0.16, bagY + 0.28, bagZ + 0.08)]
    : [V3(-m.shoulderX + 0.06, m.shoulderY + 0.10, 0.14),
       V3(-0.18, m.bustY + 0.02, 0.52), V3(0.30, m.waistY + 0.02, 0.46),
       V3(bagX - 0.16, bagY + 0.28, bagZ + 0.06)];
  g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(strapPts), 28, 0.034, 10), trim));
  return g;
}

const GARMENT_BUILDERS = {
  '上裝': buildTop, '外搭': buildOuter, '連衣裙': buildDress, '下裝': buildBottom,
  '內衣褲': buildInner, '鞋靴': buildShoes, '配飾': buildAccessory,
};

/* ============================================================================
   buildDollGroup — Node 可用（無 document 時純色材質）。wornItems 為 item 物件陣列。
   ========================================================================== */
function buildGarments(m, wornItems, helpers) {
  const g = new THREE.Group();
  const items = Array.isArray(wornItems) ? wornItems.filter(Boolean) : [];
  // 繪製順序：內衣褲 → 下裝 → 上裝/洋裝 → 外搭 → 鞋靴 → 配飾（半徑分層為主，順序為輔）
  const order = { '內衣褲': 0, '下裝': 1, '上裝': 2, '連衣裙': 2, '外搭': 3, '鞋靴': 4, '配飾': 5 };
  const sorted = items.slice().sort((a, b) => (order[a.cat] ?? 6) - (order[b.cat] ?? 6));
  for (const item of sorted) {
    const builder = GARMENT_BUILDERS[item.cat];
    if (!builder) continue;
    try { g.add(builder(m, item, helpers, helpers.itemKind(item))); }
    catch (e) { if (hasWindow && window.console) console.warn('[Doll3D] garment failed', item, e); }
  }
  return g;
}
export function buildDollGroup(rawDoll, wornItems, helpers) {
  const m = bodyMetrics(rawDoll);
  const h = resolveHelpers(helpers);
  const g = new THREE.Group();
  g.add(buildBody(m));
  g.add(buildHair(m));
  if (m.doll.glasses) g.add(buildGlasses(m));
  g.add(buildGarments(m, wornItems, h));
  g.scale.y = m.heightScale;      // 身高縮放，腳底留在 y=0
  g.userData.metrics = m;
  return g;
}

/* ============================================================================
   V3.2 模板客製化（GLB 為單一靜態網格、無骨架/表情 morph，全部在 App 端完成）：
   - 表情/五官：膚色曲面面罩（橢球、貼合實測臉部地標）蓋住烘焙五官與眼鏡，
     面罩貼圖沿用 drawFace（16 表情/8 眼/6 眉/5 鼻/腮紅/瞳色/唇色）。
   - 髮型：程序化 3D 髮型覆蓋烘焙髮（hair=-1 為模型原髮，不覆蓋）；
     烘焙髮色以貼圖換色同步，避免髮絲穿出時顏色不一致。
   - 膚色/髮色：basecolor 貼圖像素分類（色相區分膚/髮）後換色重上傳。
   - 體型：頂點變形（平滑 Y 帶權重縮放 XZ、腿長 Y 扭曲），不撕裂網格。
   - 耳朵：程序化耳（一般/尖）貼在頭側，大小/位置/旋轉可調。
   ========================================================================== */
/* V3.3 圓框眼鏡：鏡框 torus + 鼻橋 + 鏡腿到耳 + 淡鏡片；依臉部地標定位，
   跟隨臉型寬度與耳朵位置，客製化可開關（doll.glasses）。 */
function buildGlasses(m) {
  const d = m.doll, g = new THREE.Group();
  const frame = stdMat('#3d2c26', 0.38);
  const lensMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#dfeaf2'),
    roughness: 0.12, metalness: 0, transparent: true, opacity: 0.10,
    depthWrite: false, side: THREE.DoubleSide });
  const cx = m.isModel ? 0.14 : 0;
  const eyeY = m.eyeY - 0.055;
  const faceK = { oval: 0.97, egg: 1.0, round: 1.06, natural: 1.02 }[d.faceShape] ?? 1;
  const eyeDX = (m.isModel ? 0.172 : 0.195) * faceK;
  const rimRX = (m.isModel ? 0.166 : 0.174) * faceK, rimRY = rimRX * 0.92;
  const frontZ = m.isModel ? 0.405 : 0.495;
  const earY = m.headCY - 0.01 + (clamp(d.earPos, 0, 100) - 50) * 0.0045;
  for (const sgn of [-1, 1]) {
    const ex = cx + sgn * eyeDX;
    const rim = mesh(new THREE.TorusGeometry(1, 0.0115, 10, 44), frame, ex, eyeY, frontZ);
    rim.scale.set(rimRX, rimRY, 1);
    g.add(rim);
    const lens = mesh(new THREE.CircleGeometry(0.96, 36), lensMat, ex, eyeY, frontZ - 0.004);
    lens.scale.set(rimRX, rimRY, 1);
    lens.castShadow = false;
    g.add(lens);
    // 鏡腿：框外緣 → 耳上（微彎，貼頭側）
    const hinge = V3(ex + sgn * rimRX * 0.98, eyeY + rimRY * 0.30, frontZ - 0.015);
    const mid = V3(cx + sgn * (m.headR.x + 0.022) * faceK, eyeY + rimRY * 0.34, frontZ * 0.38);
    const ear = V3(cx + sgn * (m.headR.x + 0.015), earY + 0.055, m.isModel ? -0.09 : -0.02);
    g.add(mesh(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([hinge, mid, ear]), 20, 0.0105, 8), frame));
    // 鼻托
    g.add(ellipsoid(frame, 0.010, 0.020, 0.010,
      cx + sgn * eyeDX * 0.30, eyeY - rimRY * 0.46, frontZ - 0.045));
  }
  // 鼻橋（微拱）
  const bridgePts = [V3(cx - eyeDX + rimRX * 0.82, eyeY + rimRY * 0.52, frontZ),
    V3(cx, eyeY + rimRY * 0.66, frontZ + 0.012),
    V3(cx + eyeDX - rimRX * 0.82, eyeY + rimRY * 0.52, frontZ)];
  g.add(mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(bridgePts), 16, 0.0105, 8), frame));
  return g;
}
function buildFacePatch(m) {
  const d = m.doll;
  const gloss = clamp(d.skinGloss, 0, 100) / 100;
  const geo = new THREE.SphereGeometry(1, 48, 36);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ox = x, oy = y, oz = z;
    const t = clamp((-y - 0.05) / 0.85, 0, 1);          // 下顎收窄（依臉型）
    const jawK = { oval: 0.34, egg: 0.20, round: -0.04, natural: 0.13 }[d.faceShape] ?? 0.34;
    x *= 1 - jawK * Math.pow(t, 1.6);
    if (z > 0) z -= 0.10 * t * t;                        // 下巴後收
    if (y < -0.55) y = -0.55 + (y + 0.55) * 1.16;          // 下巴加長蓋住烘焙下顎
    if (z > 0 && y < -0.40) z += (-y - 0.40) * 0.20;       // 下顎前推
    if (z < 0) z *= 0.52;                                // 背面壓扁，藏進後髮不露膚色圓頂
    if (z > 0 && y > 0.15) z -= (y - 0.15) * 0.50;       // 額頭後收（減弱：面罩前推蓋住瀏海下烘焙眼鏡殘影、邊線藏進瀏海）
    if (y > 0.35) y = 0.35 + (y - 0.35) * 0.58;          // 頭頂壓低於烘焙髮
    if (oy > 0.10) x *= 1 - 0.12 * clamp((oy - 0.10) / 0.55, 0, 1);  // 額頭兩側收窄，不露膚色圓頂於瀏海旁
    /* 左頰/下顎覆蓋凸起（+x 側）：烘焙眼鏡灰色殘影會從面罩邊緣探出，
       以平滑高斯凸起把面罩該區前推＋外擴蓋住，讀作臉頰/下顎曲面 */
    if (oz > 0 && ox > 0) {
      const g = Math.exp(-(Math.pow((ox - 0.66) / 0.36, 2) + Math.pow((oy + 0.58) / 0.32, 2)));
      z += 0.20 * g; x += 0.09 * g;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  const tex = faceTexture(d);
  const mat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.80 - gloss * 0.26, metalness: 0 })
    : stdMat(d.skin, 0.7);
  if (tex) mat.userData.cachedMap = true;
  const patch = mesh(geo, mat, 0.14, m.headCY - 0.04, -0.14);
  patch.scale.set(0.45, 0.56, 0.52);
  patch.castShadow = false;
  return patch;
}
function buildModelEars(m) {
  const d = m.doll, g = new THREE.Group();
  const skin = stdMat(d.skin, 0.68);
  const skinShadow = stdMat(shade(d.skin, -16), 0.8);
  const earScale = 0.62 + clamp(d.earSize, 0, 100) / 100 * 0.85;
  const earY = m.headCY - 0.02 + (clamp(d.earPos, 0, 100) - 50) * 0.0045;
  const earTilt = (clamp(d.earRot, 0, 100) - 50) * 0.007;
  for (const s of [-1, 1]) {
    if (d.elf) {
      const len = 0.62 * earScale;
      const tiltA = 0.60 + earTilt;
      const base = V3(0.14 + s * 0.33, earY - 0.05, -0.08);
      const dir = V3(s * Math.cos(tiltA), Math.sin(tiltA), -0.10).normalize();
      const mid = base.clone().addScaledVector(dir, len * 0.52); mid.z -= 0.03;
      const tip = base.clone().addScaledVector(dir, len); tip.z -= 0.09;
      g.add(taperedTube(skin, [base, mid, tip],
        t => profileAt([[0, 0.100 * earScale], [0.35, 0.084 * earScale],
          [0.72, 0.050 * earScale], [1, 0.010]], t),
        { segs: 26, radial: 16, zFlat: 0.48, capStart: false }));
      const iBase = base.clone(); iBase.z += 0.045; iBase.y += 0.015;
      const iMid = mid.clone(); iMid.z += 0.038;
      const iTip = base.clone().addScaledVector(dir, len * 0.78); iTip.z -= 0.01;
      g.add(taperedTube(skinShadow, [iBase, iMid, iTip],
        t => profileAt([[0, 0.050 * earScale], [0.6, 0.032 * earScale], [1, 0.006]], t),
        { segs: 20, radial: 12, zFlat: 0.4, capStart: false }));
    } else {
      const ear = ellipsoid(skin, 0.050 * earScale, 0.105 * earScale, 0.080 * earScale,
        0.14 + s * 0.36, earY, -0.10);
      ear.rotation.z = -s * (0.10 + earTilt);
      g.add(ear);
      g.add(ellipsoid(skinShadow, 0.030 * earScale, 0.062 * earScale, 0.045 * earScale,
        0.14 + s * 0.395, earY, -0.07));
    }
  }
  return g;
}
/* 體型頂點變形：以原始頂點為基準，每次依滑桿重算（快取 key 避免重複計算） */
/* V3.2.3 姿勢變形 + 體型變形（raw 座標：世界 = raw × 7.18）。
   烘焙姿勢右手食指上舉（-X 側）→ 雙臂自然垂放：
   以到手臂折線（肩-肘-腕-指尖）的距離分割手臂頂點，肩部平滑權重旋轉上臂、
   肘部平滑權重把前臂/手展開垂下（長度微縮），左臂前臂同步收至對稱垂放路徑。
   姿勢先套在原始頂點上，再走既有收納/夾制/體型滑桿管線，滑桿不會把手舉回去。 */
function deformModel(root, rawDoll) {
  const meshObj = root && root.userData && root.userData.modelMesh;
  const orig = root && root.userData && root.userData.origPos;
  if (!meshObj || !orig) return;
  const d = normDoll(rawDoll);
  const key = [d.slim, d.shoulder, d.waist, d.hip, d.leg, d.faceShape, d.hair].join('|');
  if (root.userData.deformKey === key) return;
  root.userData.deformKey = key;
  const posAttr = meshObj.geometry.attributes.position;
  const arr = posAttr.array;
  const slimF = Math.pow(clamp(d.slim, 78, 130) / 100, 0.8);
  const shK = clamp(d.shoulder, 80, 125) / 100 - 1;
  const waK = clamp(d.waist, 75, 135) / 100 - 1;
  const hipK = clamp(d.hip, 80, 135) / 100 - 1;
  const legK = clamp(d.leg, 88, 112) / 100 - 1;
  const band = (y, c, w) => Math.exp(-Math.pow((y - c) / w, 2));
  /* 烘焙長髮遮罩：UV 取樣原始貼圖標記紅棕髮像素（V3.2.3 放寬至兩側髮束/後頸髮片） */
  if (!root.userData.hairMask && root.userData.baseImage && hasDocument && meshObj.geometry.attributes.uv) {
    try {
      const S = 512, cv = document.createElement('canvas'); cv.width = cv.height = S;
      const cx2 = cv.getContext('2d', { willReadFrequently: true });
      cx2.drawImage(root.userData.baseImage, 0, 0, S, S);
      const px = cx2.getImageData(0, 0, S, S).data, uv = meshObj.geometry.attributes.uv;
      const mask = new Uint8Array(posAttr.count);
      for (let i = 0; i < posAttr.count; i++) {
        const u = clamp(uv.getX(i), 0, 0.999), v = clamp(uv.getY(i), 0, 0.999);
        const p = (Math.floor((1 - v) * S) * S + Math.floor(u * S)) * 4;
        const r = px[p], g = px[p + 1], b = px[p + 2];
        const ox = orig[i * 3], oy = orig[i * 3 + 1], oz = orig[i * 3 + 2];
        const inArmZone = (ox < -0.058 && oy > 0.62 && oz > -0.012)   // 舉起的右前臂/手不是頭髮
          || (ox > 0.088 && oz > 0.025);
        const darkStrand = r < 95 && r >= g && r >= b
          && (Math.abs(ox - 0.0216) > 0.045 || oz < -0.02);
        if (!inArmZone && oy > 0.60 && oy < 0.92 && Math.abs(ox - 0.0216) < 0.128
            && ((r > g + 10 && r > b + 22 && r < 190) || darkStrand)) mask[i] = 1;
      }
      root.userData.hairMask = mask;
    } catch (e) { root.userData.hairMask = new Uint8Array(posAttr.count); }
  }
  const hairMask = root.userData.hairMask;
  const shortHair = [5, 6, 11, 12, 15].includes(d.hair);
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const AX = 0, AZ = -0.011, HIPY = 0.52;
  /* --- 手臂地標（raw）：烘焙姿勢 → 垂放目標（與 modelMetrics.armPaths 對齊） --- */
  const ARM = {
    '-1': { S0: [-0.098, 0.778, 0.005], E0: [-0.135, 0.665, 0.020], W0: [-0.104, 0.818, 0.062], F0: [-0.088, 0.920, 0.078],
            St: [-0.089, 0.780, 0.003], Et: [-0.118, 0.646, 0.006], Wt: [-0.115, 0.521, 0.020], Ft: [-0.113, 0.465, 0.024],
            foreScale: 0.72 },
     '1': { S0: [0.098, 0.778, 0.005], E0: [0.131, 0.630, 0.008], W0: [0.125, 0.474, 0.056], F0: [0.120, 0.420, 0.070],
            St: [0.089, 0.780, 0.003], Et: [0.118, 0.646, 0.006], Wt: [0.115, 0.521, 0.020], Ft: [0.113, 0.465, 0.024],
            foreScale: 0.86 },
  };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  /* 點到線段最近點：回傳 [距離, t, 最近點] */
  const segNear = (px, py, pz, a, b) => {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const t = clamp(((px - a[0]) * abx + (py - a[1]) * aby + (pz - a[2]) * abz)
      / Math.max(1e-9, abx * abx + aby * aby + abz * abz), 0, 1);
    const cx = a[0] + abx * t, cy = a[1] + aby * t, cz = a[2] + abz * t;
    return [Math.hypot(px - cx, py - cy, pz - cz), t, cx, cy, cz];
  };
  /* Rodrigues 旋轉：點 p 繞軸 axis（過 pivot）轉 angle */
  const rotAxis = (px, py, pz, pivot, axis, angle) => {
    const vx = px - pivot[0], vy = py - pivot[1], vz = pz - pivot[2];
    const c = Math.cos(angle), s2 = Math.sin(angle), ic = 1 - c;
    const dot = axis[0] * vx + axis[1] * vy + axis[2] * vz;
    return [
      pivot[0] + vx * c + (axis[1] * vz - axis[2] * vy) * s2 + axis[0] * dot * ic,
      pivot[1] + vy * c + (axis[2] * vx - axis[0] * vz) * s2 + axis[1] * dot * ic,
      pivot[2] + vz * c + (axis[0] * vy - axis[1] * vx) * s2 + axis[2] * dot * ic,
    ];
  };
  for (const k of ['-1', '1']) {   // 預算每臂的旋轉軸/角（上臂繞肩、前臂繞肘展開）
    const A = ARM[k];
    const dU0 = norm(sub(A.E0, A.S0)), dUt = norm(sub(A.Et, A.St));
    A.upAxis = norm(cross(dU0, dUt));
    A.upAngle = Math.acos(clamp(dU0[0] * dUt[0] + dU0[1] * dUt[1] + dU0[2] * dUt[2], -1, 1));
    const dF0 = norm(sub(A.F0, A.E0)), dFt = norm(sub(A.Ft, A.Et));
    A.foreAxis = norm(cross(dF0, dFt));
    A.foreAngle = Math.acos(clamp(dF0[0] * dFt[0] + dF0[1] * dFt[1] + dF0[2] * dFt[2], -1, 1));
  }
  for (let i = 0; i < posAttr.count; i++) {
    const x = orig[i * 3], y = orig[i * 3 + 1], z = orig[i * 3 + 2];
    const isHairV = hairMask && hairMask[i];
    let tx = x, ty = y, tz = z;
    /* ===== 1) 姿勢：雙臂垂放（只動手臂折線附近、非髮頂點） ===== */
    if (y > 0.38 && y < 0.94 && Math.abs(x) > 0.040 && (!isHairV || (x < -0.055 && z > 0.006))) {
      const A = ARM[x < 0 ? '-1' : '1'];
      const up = segNear(x, y, z, A.S0, A.E0);
      const fo1 = segNear(x, y, z, A.E0, A.W0);
      const fo2 = segNear(x, y, z, A.W0, A.F0);
      const fo = fo1[0] <= fo2[0] ? fo1 : fo2;
      const foreT = fo === fo1 ? fo1[1] * 0.62 : 0.62 + fo2[1] * 0.38;   // 沿前臂 0..1
      /* 前臂/手權重：離折線越近越全；肘附近平滑展開不撕裂；排除軀幹/頭/包 */
      let wFore = smooth(0.060, 0.026, fo[0]) * smooth(0.0, 0.17, foreT);
      if (x < 0 && z < -0.012) wFore = 0;                    // 背後髮/背部不動
      if (x > 0 && z < 0.012 && y < 0.56) wFore = 0;         // 右側烘焙包不動（另行收納）
      if (y > 0.84 && Math.abs(x) < 0.052) wFore = 0;        // 臉側不動
      let wUp = smooth(0.072, 0.032, up[0]) * (1 - wFore);
      if (y > 0.815) wUp = 0;                                // 肩上/頸/髮不動
      if (wUp > 0.001) {                                     // 上臂繞肩旋轉到垂放方向
        const r = rotAxis(tx, ty, tz, A.S0, A.upAxis, A.upAngle * wUp);
        tx = r[0]; ty = r[1]; tz = r[2];
        tz = lerp(tz, tz + (A.Et[2] - A.E0[2]) * up[1], wUp);
      }
      if (wFore > 0.001) {                                   // 前臂繞肘展開垂下 + 長度微縮
        const r = rotAxis(tx, ty, tz, A.Et, A.foreAxis, A.foreAngle * wFore);
        const k = lerp(1, A.foreScale, wFore);
        tx = A.Et[0] + (r[0] - A.Et[0]) * k;
        ty = A.Et[1] + (r[1] - A.Et[1]) * k;
        tz = A.Et[2] + (r[2] - A.Et[2]) * k;
      }
    }
    /* 垂放後到手臂折線的距離（後續夾制/收納避開手臂用） */
    let armDist = 9, armNear = null, armSeg = 0;
    if (ty > 0.38 && ty < 0.94 && Math.abs(tx) > 0.045) {
      const A = ARM[tx < 0 ? '-1' : '1'];
      const segs = [[A.St, A.Et], [A.Et, A.Wt], [A.Wt, A.Ft]];
      for (let si = 0; si < 3; si++) {
        const n = segNear(tx, ty, tz, segs[si][0], segs[si][1]);
        if (n[0] < armDist) { armDist = n[0]; armNear = n; armSeg = si; }
      }
    }
    const nearArm = armDist < 0.021;   // 手臂核心才跳過軀幹/腿夾制，垂手旁的短褲/包仍收納
    let tucked = false;   // 已收納的包/殘片不再被手臂夾制拉回手邊
    /* ===== 2) 體型滑桿縮放係數（頭部少受影響；手臂只吃一部分不穿出臂殼） ===== */
    const headTaper = 1 - 0.68 * smooth(0.80, 0.89, ty);
    let s = 1 + (slimF - 1) * headTaper;
    s *= 1 + 0.92 * shK * band(ty, 0.775, 0.058)
           + waK * band(ty, 0.575, 0.068)
           + hipK * band(ty, 0.495, 0.072);
    const sEff = lerp(s, 1 + (s - 1) * 0.30, smooth(0.048, 0.026, armDist));
    const tLeg = smooth(HIPY - 0.07, HIPY + 0.07, ty);
    let ny = ty + legK * (ty * (1 - tLeg) + HIPY * tLeg);    // 腿長：腳底不動、臀以上平移
    if (d.faceShape === 'oval' && y > 0.80 && y < 0.85 && Math.abs(x - 0.0216) < 0.05 && z > -0.03)
      ny -= 0.007 * clamp((0.85 - y) / 0.05, 0, 1);
    /* ===== 3) 收納烘焙凸起（上衣前片/側包），讓有機殼包得住 ===== */
    const tuckF = smooth(0.56, 0.62, ty) * (1 - smooth(0.68, 0.74, ty));
    if (armDist > 0.016 || Math.abs(tx) < 0.082) {
      if (tuckF > 0 && tz > 0.048 && tx > -0.03) tz = lerp(tz, 0.048 + (tz - 0.048) * 0.10, tuckF);
      if (tuckF > 0 && tx < -0.088 && tz > 0.024) tx = lerp(tx, -0.088 + (tx + 0.088) * 0.35, tuckF);
      if (tuckF > 0 && tx > 0.088 && tz > 0.020) tx = lerp(tx, 0.088 + (tx - 0.088) * 0.35, tuckF);
      /* 側包整體收進軀幹殼（垂放的手在包外側，不受影響） */
      if (tx > 0.064 && ty > 0.38 && ty < 0.66 && tz < 0.058) {
        tx = lerp(tx, 0.050, 0.97); tz = lerp(tz, -0.030, 0.92); tucked = true;
      }
      if (tx < -0.068 && ty > 0.38 && ty < 0.68 && tz < 0.052) {
        tx = lerp(tx, -0.054, 0.96); tz = lerp(tz, -0.030, 0.90); tucked = true;
      }
    }
    /* 臉型：下顎平滑收窄（瓜子臉最明顯） */
    if (y > 0.80 && y < 0.915 && Math.abs(tx - 0.0216) < 0.078 && tz > -0.055) {
      const jt = Math.pow(clamp((0.905 - y) / 0.085, 0, 1), 1.5);
      const jk = { oval: 0.30, egg: 0.17, round: -0.05, natural: 0.08 }[d.faceShape] ?? 0.30;
      tx = 0.0216 + (tx - 0.0216) * (1 - jk * jt);
    }
    /* 短髮：烘焙長髮束（含兩側/後頸髮片）收進髮帽，不垂胸/背、不露深色塊 */
    if (shortHair && isHairV && y < 0.875) {
      const hf = clamp((0.875 - y) / 0.060, 0, 1);
      tx = lerp(tx, 0.0216 + (tx - 0.0216) * 0.24, hf);
      tz = lerp(tz, -0.024, hf * 0.90);
      ny = lerp(ny, 0.862, hf * 0.85);
    } else if (shortHair && y > 0.60 && y < 0.87 && Math.abs(x - 0.0216) > 0.055
        && z < 0.035 && !(x < -0.058 && z > 0.020)) {
      const hf = 0.92 * clamp((0.87 - y) / 0.08, 0, 1);   // 髮束鄰近頂點同步收，不拉出緞帶
      tx = lerp(tx, 0.0216 + (tx - 0.0216) * 0.38, hf);
      tz = lerp(tz, -0.024, hf * 0.85);
      ny = lerp(ny, 0.862, hf * 0.88);
    }
    /* 側邊殘片（包/袖口）整片收進軀幹殼，避免腰側出現拉伸條紋片 */
    if (Math.abs(tx) > 0.072 && ty > 0.42 && ty < 0.73 && armDist > 0.020
        && (shortHair || !isHairV)) {
      tx = lerp(tx, Math.sign(tx) * 0.053, 0.94);
      tz = lerp(tz, -0.022, 0.85);
      tucked = true;
    }
    if (Math.abs(tx) > 0.100 && ty >= 0.73 && ty < 0.82 && armDist > 0.030
        && (shortHair || !isHairV)) {
      tx = lerp(tx, Math.sign(tx) * 0.077, 0.92);
      tz = lerp(tz, -0.010, 0.80);
    }
    /* ===== 4) 烘焙軀幹夾進有機截面（吊帶/高領/短褲縮到膚色殼內，殼才貼身） ===== */
    if (!nearArm && ty > 0.36 && ty < 0.86 && Math.abs(tx) < 0.125 && (shortHair || !isHairV)) {
      const wT = smooth(0.34, 0.40, ty) * (1 - smooth(0.835, 0.865, ty));
      if (wT > 0) {
        const rxT = profileAt([[0.36, 0.064], [0.47, 0.068], [0.58, 0.057], [0.68, 0.062],
          [0.76, 0.058], [0.81, 0.042], [0.86, 0.030]], ty);
        const czT = -0.011;
        const rzT = tz >= czT
          ? profileAt([[0.36, 0.028], [0.47, 0.030], [0.58, 0.021], [0.68, 0.030],
              [0.76, 0.025], [0.86, 0.018]], ty)
          : profileAt([[0.36, 0.044], [0.58, 0.040], [0.76, 0.038], [0.86, 0.032]], ty);
        const dxT = tx - 0.002, dzT = tz - czT;
        const qT = Math.pow(Math.abs(dxT) / rxT, 2.0) + Math.pow(Math.abs(dzT) / rzT, 2.0);
        if (qT > 1) {
          const kT = Math.pow(qT, -1 / 2.0);
          tx = lerp(tx, 0.002 + dxT * kT, wT);
          tz = lerp(tz, czT + dzT * kT, wT);
        }
      }
    }
    /* ===== 5) 手臂夾進垂放臂截面：烘焙寬袖/袖口方塊收進臂殼/袖管 ===== */
    if (!tucked && armNear && armDist > 0.004 && armDist < 0.105 && (!isHairV || tz > 0.006)) {
      const maxR = armSeg === 0 ? lerp(0.0185, 0.0148, armNear[1])
        : armSeg === 1 ? lerp(0.0132, 0.0090, armNear[1]) : 0.0088;
      const curDist = Math.hypot(tx - armNear[2], ty - armNear[3], tz - armNear[4]);
      if (curDist > maxR && curDist < 0.065 && Math.abs(tx) > 0.052) {
        const k = maxR / curDist;
        tx = armNear[2] + (tx - armNear[2]) * k;
        ty = armNear[3] + (ty - armNear[3]) * k;
        tz = armNear[4] + (tz - armNear[4]) * k * (armSeg === 2 ? 0.55 : 1);
        ny = ty + legK * (ty * (1 - tLeg) + HIPY * tLeg);
      }
    }
    /* ===== 6) 腿/襪夾進腿截面（大腿→小腿半徑漸縮） ===== */
    if (ty > 0.05 && ty < 0.52 && Math.abs(tx) > 0.006 && Math.abs(tx) < 0.125 && !nearArm) {
      const wL = smooth(0.05, 0.09, ty) * (1 - smooth(0.50, 0.545, ty));
      if (wL > 0) {
        const lcx = tx < 0 ? -0.041 : 0.041, lcz = -0.024;
        const rL = profileAt([[0.05, 0.0122], [0.12, 0.0132], [0.20, 0.0170],
          [0.27, 0.0190], [0.38, 0.0275], [0.52, 0.0295]], ty);
        const dxL = tx - lcx, dzL = tz - lcz;
        const qL = Math.pow(Math.abs(dxL) / rL, 2.0) + Math.pow(Math.abs(dzL) / (rL * 0.96), 2.0);
        if (qL > 1) {
          const kL = Math.pow(qL, -1 / 2.0);
          tx = lerp(tx, lcx + dxL * kL, wL);
          tz = lerp(tz, lcz + dzL * kL, wL);
        }
      }
    }
    /* 短褲前片/寬褲管收納 */
    const shortF = smooth(0.33, 0.39, ty) * (1 - smooth(0.46, 0.52, ty));
    if (!nearArm && shortF > 0 && tz > 0.012) tz = lerp(tz, 0.012 + (tz - 0.012) * 0.22, shortF);
    if (ty > 0.36 && ty < 0.50 && Math.abs(tx) < 0.035 && tz > 0.0)
      tz = lerp(tz, -0.012, 0.90);   // 短褲襠部收進內褲/大腿間
    if (!nearArm && shortF > 0 && Math.abs(tx) > 0.078) tx = lerp(tx, Math.sign(tx) * (0.078 + (Math.abs(tx) - 0.078) * 0.30), shortF);
    /* 烘焙 chunky 鞋收進塑形腳殼（不再巨鞋/腳團穿出） */
    if (ty < 0.20 && Math.abs(tx) < 0.028) {   // 兩腳之間的烘焙鞋底片收進腳下
      tx = lerp(tx, tx < 0 ? -0.035 : 0.035, 0.94); tz = lerp(tz, -0.040, 0.94); ny = lerp(ny, 0.001, 0.94);
    }
    const shoeF = 1 - smooth(0.070, 0.145, ty);
    if (ty < 0.055) { tx = lerp(tx, tx < 0 ? -0.035 : 0.035, 0.90); tz = lerp(tz, -0.032, 0.92); ny = lerp(ny, 0.003, 0.92); }
    if (ty < 0.025) { tx = lerp(tx, tx < 0 ? -0.035 : 0.035, 0.96); tz = lerp(tz, -0.032, 0.96); ny = lerp(ny, 0.002, 0.96); }
    if (shoeF > 0) {
      tz = lerp(tz, -0.010 + (tz + 0.010) * 0.12, shoeF);
      const fcx = tx < 0 ? -0.036 : 0.036;
      tx = lerp(tx, fcx + (tx - fcx) * 0.35, shoeF);
      ny = lerp(ny, ny * 0.12, shoeF * 0.94);
    }
    arr[i * 3] = AX + (tx - AX) * sEff;
    arr[i * 3 + 1] = ny;
    arr[i * 3 + 2] = AZ + (tz - AZ) * Math.pow(sEff, 0.9);
  }
  posAttr.needsUpdate = true;
  meshObj.geometry.computeVertexNormals();   // 平滑法線：旋轉後的肩/肘不撕裂
  if (meshObj.geometry.attributes.normal) meshObj.geometry.attributes.normal.needsUpdate = true;
}
/* 膚色/髮色貼圖換色：色相分類像素（膚 hue≈18-42、髮 hue≈0-20 且較暗），保留明暗 */
function recolorModel(root, rawDoll) {
  const meshObj = root && root.userData && root.userData.modelMesh;
  if (!meshObj || !hasDocument) return;
  const d = normDoll(rawDoll);
  const mat = meshObj.material;
  mat.metalness = 0;
  mat.roughness = 0.96 - (clamp(d.skinGloss, 0, 100) / 100) * 0.42;   // V3.2.3 低光澤去塑膠感
  if (mat.roughnessMap || mat.metalnessMap || mat.normalMap) {          // 移除烘焙高光/法線貼圖（塑膠/刻面感）
    mat.roughnessMap = null; mat.metalnessMap = null; mat.normalMap = null; mat.needsUpdate = true;
  }
  const img = root.userData.baseImage;
  if (!img) return;
  const key = d.skin + '|' + d.hairColor;
  if (root.userData.recolorKey === key) return;
  root.userData.recolorKey = key;
  try {
    const S = 2048;
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, S, S);
    const id = ctx.getImageData(0, 0, S, S);
    const px = id.data;
    const skinT = hexRgb(d.skin), hairT = hexRgb(d.hairColor);
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      /* 烘焙衣物像素改膚色：深藍吊帶/短褲/包、白高領/襪、黑鞋穿出殼時
         讀作皮膚陰影而非衣物。暖棕髮（r>b+24）與膚色不動。 */
      {
        const mx0 = Math.max(r, g, b), mn0 = Math.min(r, g, b);
        const val0 = mx0 / 255, sat0 = (mx0 - mn0) / Math.max(1, mx0);
        const warmBrown = r > b + 24 && r > g + 8;
        const isNavy = b > r + 8;
        const isWhiteGrey = sat0 < 0.20 && val0 > 0.45;
        const isNearBlack = val0 < 0.17 && !warmBrown;
        if (!warmBrown && (isNavy || isWhiteGrey || isNearBlack)) {
          const ratio = clamp(0.70 + val0 * 0.45, 0.70, 1.06), a = 0.97;
          px[i]     = lerp(r, Math.min(255, skinT[0] * ratio), a);
          px[i + 1] = lerp(g, Math.min(255, skinT[1] * ratio), a);
          px[i + 2] = lerp(b, Math.min(255, skinT[2] * ratio), a);
          continue;
        }
      }
      if (r < 98 && r > g + 4 && r > b + 6) {   // 近黑烘焙髮束 → 髮色（淺髮不殘留黑塊）
        px[i] = Math.min(255, hairT[0] * 0.58);
        px[i + 1] = Math.min(255, hairT[1] * 0.58);
        px[i + 2] = Math.min(255, hairT[2] * 0.58);
        continue;
      }
      if (!(r > g + 10 && g >= b - 2 && r > b + 16)) continue;   // 只處理暖色像素
      const mx = r, mn = Math.min(g, b), delta = mx - mn;
      if (delta < 18) continue;
      const hue = 60 * ((g - b) / delta);                        // r 為最大值時的色相（度）
      const val = mx / 255, sat = delta / Math.max(1, mx);
      let skinW = 0, hairW = 0;
      if (val > 0.42 && sat > 0.14 && sat < 0.68 && hue > 13 && hue < 48)
        skinW = Math.min(1, (hue - 13) / 9) * Math.min(1, (48 - hue) / 9 + 0.4);
      if (val < 0.62 && sat > 0.15 && hue > -14 && hue < 18)
        hairW = Math.min(1, (18 - hue) / 8 + 0.2) * (val > 0.50 ? (0.62 - val) / 0.12 : 1);
      if (skinW > 0.03 && skinW >= hairW) {
        const ratio = clamp(val / 0.80, 0.52, 1.28), a = Math.min(0.94, skinW);
        px[i]     = lerp(r, Math.min(255, skinT[0] * ratio), a);
        px[i + 1] = lerp(g, Math.min(255, skinT[1] * ratio), a);
        px[i + 2] = lerp(b, Math.min(255, skinT[2] * ratio), a);
      } else if (hairW > 0.03) {
        const ratio = clamp(val / 0.34, 0.54, 1.45), a = Math.min(0.95, hairW);   // 深色烘焙髮束換淺髮色不殘留黑塊
        px[i]     = lerp(r, Math.min(255, hairT[0] * ratio), a);
        px[i + 1] = lerp(g, Math.min(255, hairT[1] * ratio), a);
        px[i + 2] = lerp(b, Math.min(255, hairT[2] * ratio), a);
      }
    }
    ctx.putImageData(id, 0, 0);
    const tex = new THREE.CanvasTexture(cv);
    tex.flipY = false;                                            // glTF UV 方向
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    if (root.userData.recolorTex) root.userData.recolorTex.dispose();
    root.userData.recolorTex = tex;
    mat.map = tex;
    mat.needsUpdate = true;
  } catch (e) {
    if (hasWindow && window.console) console.warn('[Doll3D] recolor failed', e);
  }
}

/* 預設內衣褲底層：膚色殼包住烘焙服裝（高領/吊帶/短褲/袖子/襪子），
   外加貼合胸衣+內褲；換裝衣物疊在外面，脫下回到內衣褲狀態。 */
function buildBaseShell(m, wornItems, helpers) {
  const g = new THREE.Group();
  const skin = skinMat(m.doll);
  const L = m.legShift;
  /* V3.2.3 有機膚色軀幹殼（肩斜/胸丘/腰凹/臀丘）包住烘焙服裝，
     內衣褲與換裝衣物用同一殼疊在外面；脫下回到內衣褲狀態。 */
  g.add(torsoShell(m, skin, 3.16 + L, 6.10 + L, -0.006,
    { dip: 0.16, steps: 48, rScale: t => t < 0.14 ? 0.74 + t / 0.14 * 0.26 : 1 }));
  // 脖子：漸細管連到下顎（頭心 x≈0.14，脖子微偏銜接），蓋住烘焙高領
  g.add(taperedTube(skin, [V3(0.03, 5.62 + L, 0.0), V3(0.06, 5.95 + L, 0.01), V3(0.09, 6.30 + L, 0.0)],
    t => profileAt([[0, 0.225], [0.55, 0.178], [1, 0.150]], t),
    { segs: 24, radial: 24, capStart: false, capEnd: false, zFlat: 0.92 }));
  for (const sgn of [-1, 1]) {   // 斜方肌斜坡：頸側平滑斜下到肩尖（無方肩/肩球）
    const trap = ellipsoid(skin, 0.285, 0.080, 0.19,
      0.03 + sgn * 0.29, 5.71 + L, -0.03);
    trap.rotation.z = -sgn * 0.42;
    g.add(trap);
  }
  for (const sgn of [-1, 1]) {
    /* 腿：一體變徑管（大腿→膝→小腿肚→踝），不再是等粗柱子 */
    const hip = V3(sgn * m.leg.hip.x, m.hipY + 0.14, -0.08);
    const thighMid = V3(sgn * 0.295, 2.95 + L * 0.55, -0.07);
    const knee = V3(sgn * m.leg.knee.x, m.kneeY, -0.09);
    const calf = V3(sgn * 0.270, 1.42, -0.14);
    const shin = V3(sgn * 0.260, 0.82, -0.11);
    const ank = V3(sgn * m.leg.ankle.x, 0.34, -0.10);
    const hipBall = ellipsoid(skin, 0.255, 0.36, 0.205, hip.x, hip.y - 0.10, -0.06);
    hipBall.rotation.z = sgn * 0.06;
    g.add(hipBall);   // 大腿根圓潤融入臀部
    g.add(taperedTube(skin, [hip, thighMid, knee, calf, shin, ank],
      t => profileAt([[0, 0.280], [0.22, 0.252], [0.44, 0.188], [0.52, 0.168],
        [0.62, 0.188], [0.79, 0.142], [0.92, 0.106], [1, 0.090]], t) * Math.sqrt(m.slimF || 1),
      { segs: 56, radial: 28, capStart: false, capEnd: false, zFlat: 0.96 }));
    /* 腳：塑形球體（腳背漸低、趾端收窄、腳底壓平）+ 腳跟 + 腳趾，不再是圓球團 */
    const hasShoes = (wornItems || []).some(it => it && it.cat === '鞋靴');
    const footGeo = new THREE.SphereGeometry(1, 30, 22);
    {
      const pos = footGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const front = clamp((z - 0.10) / 0.90, 0, 1);
        x *= 1 - 0.36 * front * front;
        if (y < -0.50) y = -0.50 + (y + 0.50) * 0.32;
        if (y > 0) y *= 1 - 0.34 * front;
        pos.setXYZ(i, x, y, z);
      }
      footGeo.computeVertexNormals();
    }
    const foot = mesh(footGeo, skin, sgn * m.leg.ankle.x, 0.084, 0.055);
    foot.scale.set(0.112, 0.080, 0.405);   // V3.3 正常腳長（約身高 12%，含腳跟/趾約 15%）
    g.add(foot);
    g.add(ellipsoid(skin, 0.096, 0.098, 0.110, sgn * m.leg.ankle.x, 0.104, -0.235));  // 腳跟/踝
    for (let i = 0; i < 4; i++) {   // 腳趾（大拇指在內側較大）
      const inner = sgn > 0 ? i : 3 - i;
      const tr = 0.027 - inner * 0.004;
      g.add(ellipsoid(skin, tr, tr * 0.75, tr * 1.7,
        sgn * m.leg.ankle.x + (i - 1.5) * 0.048, 0.048, 0.435 - inner * 0.018));
    }
    /* 手臂：三角肌斜坡 + 一體變徑管（上臂→肘→前臂肌腹→腕）自然垂放，
       蓋住旋轉垂下後的烘焙手臂/袖子；手掌+手指垂在大腿旁。 */
    const path = m.armPaths[String(sgn)];
    const sh = path.shoulder, el = path.elbow, wr = path.wrist;
    const delt = ellipsoid(skin, 0.168, 0.268, 0.168, sh.x + sgn * 0.014, sh.y - 0.20, sh.z - 0.01);
    delt.rotation.z = sgn * 0.36;   // 三角肌斜坡融入上臂（無方肩切口）
    g.add(delt);
    const upperMid = sh.clone().lerp(el, 0.42); upperMid.x += sgn * 0.016;
    const foreMid = el.clone().lerp(wr, 0.30); foreMid.z += 0.016;
    const shIn = sh.clone(); shIn.x -= sgn * 0.03; shIn.y -= 0.13;
    g.add(taperedTube(skin, [shIn, upperMid, el, foreMid, wr],
      t => profileAt([[0, 0.182], [0.16, 0.168], [0.42, 0.130], [0.52, 0.114],
        [0.64, 0.126], [0.84, 0.100], [1, 0.076]], t) * Math.sqrt(m.slimF || 1),
      { segs: 56, radial: 28, capStart: true, zFlat: 0.94 }));
    // 手：壓扁手掌 + 四指（微彎）+ 拇指，掌心朝大腿
    const handDir = wr.clone().sub(el).normalize();
    const side = V3(-handDir.y, handDir.x, 0).normalize();
    if (side.x * sgn < 0) side.negate();
    const palmC = wr.clone().addScaledVector(handDir, 0.132);
    const palm = ellipsoid(skin, 0.088, 0.152, 0.042, palmC.x, palmC.y, palmC.z + 0.006);
    palm.quaternion.setFromUnitVectors(V3(0, 1, 0), handDir.clone().negate());
    g.add(palm);
    const fingerBase = wr.clone().addScaledVector(handDir, 0.235);
    const fingerLens = [0.158, 0.184, 0.170, 0.128];
    for (let i = 0; i < 4; i++) {
      const off = (i - 1.5) * 0.038;
      const fa = fingerBase.clone().addScaledVector(side, off);
      const fb = fa.clone().addScaledVector(handDir, fingerLens[i] * 0.55)
        .addScaledVector(side, off * 0.10);
      const fc = fb.clone().addScaledVector(handDir, fingerLens[i] * 0.48);
      fc.z -= 0.018;                                   // 指尖微向掌心彎
      g.add(taperedTube(skin, [fa, fb, fc],
        t => profileAt([[0, 0.019], [0.7, 0.017], [1, 0.010]], t),
        { segs: 12, radial: 10, capStart: false }));
    }
    const thumbA = wr.clone().addScaledVector(handDir, 0.09)
      .addScaledVector(side, -sgn * 0.058); thumbA.z += 0.038;
    const thumbB = thumbA.clone().addScaledVector(handDir, 0.125)
      .addScaledVector(side, -sgn * 0.030); thumbB.z += 0.026;
    g.add(taperedTube(skin, [thumbA, thumbB],
      t => profileAt([[0, 0.025], [1, 0.013]], t), { segs: 10, radial: 10, capStart: false }));
  }
  const hasInner = (wornItems || []).some(it => it && it.cat === '內衣褲');
  const torsoCovered = (wornItems || []).some(it => it && ['上裝', '連衣裙', '外搭'].includes(it.cat));
  if (!hasInner && !torsoCovered) g.add(buildInner(m, { name: '粉色內衣褲', cat: '內衣褲', color: '粉色' }, helpers));
  g.position.z = -0.08;
  return g;
}
/* GLB 模型版：modelRoot 為已縮放/置中的模型（重複使用、不可 dispose）；
   衣物以 modelMetrics（slim=100）生成，身高 scaleY、身形 scaleX/Z 套在整個 group，
   模型與衣物一起縮放、不重複計算。 */
export function buildModelGroup(rawDoll, wornItems, helpers, modelRoot) {
  const d = normDoll(rawDoll);
  const m = modelMetrics(d);
  const h = resolveHelpers(helpers);
  const g = new THREE.Group();
  if (modelRoot) {
    deformModel(modelRoot, d);          // 身形/肩寬/腰圍/臀圍/腿長：頂點變形
    recolorModel(modelRoot, d);         // 膚色/髮色/光澤：貼圖換色
    g.add(modelRoot);
  }
  g.add(buildFacePatch(m));             // 表情/五官面罩（蓋烘焙五官與眼鏡）
  g.add(buildModelEars(m));             // 耳朵（一般/尖、大小/位置/旋轉）
  if (d.glasses) g.add(buildGlasses(m));   // V3.3 圓框眼鏡（原型預設戴）
  if (d.hair < 0) {                     // 模型原髮：補一片瀏海蓋住面罩額頭上緣，與烘焙髮同色
    const fringe = new THREE.Group();
    fringe.add(bangs(hairMat(shade(d.hairColor, -16), 0.58), m, Math.PI / 2, 2.30, 0.44, 1.00, 0));
    fringe.position.set(0.14, -0.05, -0.02);
    fringe.scale.set(1.0, 1.0, 0.85);
    g.add(fringe);
  }
  { /* 前髮束覆蓋片：沿烘焙兩側前髮束路徑覆蓋同色髮束（烘焙髮貼圖低飽和、
       純顏色換色分不出來；覆蓋片保證換髮色/髮型時前髮束顏色一致） */
    const strandMat = hairMat(shade(d.hairColor, -8), 0.56);
    const shortStyle = [5, 6, 11, 12, 15].includes(d.hair);   // 及肩髮也跳過前髮束覆蓋片
    if (!shortStyle) {
    const endY = (m.headCY - (shortStyle ? 0.78 : 1.55));
    const L = m.legShift;
    const paths = [
      [V3(-0.24, 6.66 + L, 0.10), V3(-0.31, 6.10 + L, 0.17), V3(-0.33, 5.55 + L, 0.16), V3(-0.31, endY, 0.12)],
      [V3(0.44, 6.66 + L, 0.10), V3(0.48, 6.10 + L, 0.17), V3(0.50, 5.55 + L, 0.16), V3(0.48, endY, 0.12)],
    ];
    for (const pts of paths) {
      g.add(taperedTube(strandMat, pts,
        t => profileAt([[0, 0.095], [0.35, 0.125], [0.75, 0.105], [1, 0.042]], t),
        { segs: 30, radial: 16, zFlat: 0.55, capStart: false }));
    }
    }
  }
  if (d.hair >= 0) {                    // 16 種程序化髮型覆蓋烘焙髮；hair=-1 模型原髮
    const hair = buildHair(m);
    hair.position.set(0.10, -0.05, -0.03);
    hair.scale.set(1.02, 1.0, 1.02);
    g.add(hair);
  }
  g.add(buildBaseShell(m, wornItems, h));   // 預設內衣褲底層（膚色殼+胸衣內褲）
  const garments = buildGarments(m, wornItems, h);
  garments.position.z = -0.08;          // 身體軸 z≈-0.08，衣物殼對齊
  g.add(garments);
  g.scale.set(1, m.heightScale, 1);     // 身高整體縮放，腳底留在地面
  g.userData.metrics = m;
  g.userData.isModelGroup = true;
  return g;
}
function disposeGroup(group) {
  if (!group) return;
  group.traverse(obj => {
    if (obj.userData && obj.userData.keepModel) return;   // GLB 模型重複使用，永不釋放
    if (obj.geometry) obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    for (const mat of mats) {
      if (mat.map && mat.userData.ownMap) mat.map.dispose();   // 布料 clone
      mat.dispose();                                            // 快取貼圖本體不釋放
    }
  });
}

/* ============================================================================
   執行期：renderer / 相機取景 / 觸控旋轉 / 快照。只在瀏覽器啟用。
   ========================================================================== */
const state = {
  inited: false, renderer: null, scene: null, camera: null, canvas: null,
  host: null, mode: 'dress', close: false, autoRotate: false,
  rotGroup: null, swayGroup: null, dollGroup: null, floor: null,
  rotY: 0, velY: 0, pitch: 0.045, zoom: 1,
  camTarget: V3(0, 3.62, 0), camDist: 14,
  goalTarget: V3(0, 3.62, 0), goalDist: 14,
  needsRebuild: false, pendingUpdate: false, lastW: 0, lastH: 0,
  dragging: false, lastTime: 0,
  modelStatus: 'idle', modelRoot: null, modelOverlay: null,   // idle|loading|loaded|error
};
function probeWebGL() {
  if (!hasDocument) return false;
  try {
    const cv = document.createElement('canvas');
    const gl = cv.getContext('webgl2') || cv.getContext('webgl') ||
      cv.getContext('experimental-webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    return true;
  } catch (e) { return false; }
}
const webglAvailable = probeWebGL();

function hostForMode(mode) {
  if (!hasDocument) return null;
  return document.getElementById(mode === 'custom' ? 'customGlHost' : 'glHost');
}
/* 取景：依 host 長寬比算剛好框住全身/頭肩的距離，再乘使用者縮放 */
function fitDistance(aspect, close, legShift) {
  const fov = 32 * Math.PI / 180;
  const modelClose = close && state.modelStatus === 'loaded';
  const fitH = modelClose ? 1.95 : close ? 2.70 : 8.00 + Math.max(0, legShift || 0) * 1.2;
  const fitW = modelClose ? 1.85 : close ? 2.2 : 3.7;
  const dH = (fitH / 2) / Math.tan(fov / 2);
  const dW = (fitW / 2) / (Math.tan(fov / 2) * Math.max(0.2, aspect));
  return Math.max(dH, dW);
}
function framingGoal(aspect) {
  const close = state.mode === 'custom' && state.close;
  const doll = (hasWindow && window.WardrobeApp && window.WardrobeApp.doll) || DEFAULT_DOLL;
  const shift = (clamp(doll.leg || 100, 60, 150) - 100) * (state.modelStatus === 'loaded' ? 0.037 : 0.012);
  const closeY = state.modelStatus === 'loaded' ? 6.58 + shift : 6.12 + shift;   // 模型臉部特寫：頭肩大畫面
  return {
    target: close ? V3(0, closeY, 0) : V3(0, 3.62 + shift * 0.5, 0),
    dist: fitDistance(aspect, close, shift) * state.zoom,
  };
}
function applyCamera() {
  const cam = state.camera;
  if (!cam) return;
  const p = state.pitch, d = clamp(state.camDist, 2.2, 26);
  cam.position.set(
    state.camTarget.x,
    state.camTarget.y + Math.sin(p) * d,
    state.camTarget.z + Math.cos(p) * d);
  cam.lookAt(state.camTarget);
}
function currentAspect() {
  const h = state.host;
  if (h && h.clientWidth > 0 && h.clientHeight > 0) return h.clientWidth / h.clientHeight;
  return state.camera ? state.camera.aspect : 0.55;
}
function refit(snap) {
  const goal = framingGoal(currentAspect());
  state.goalTarget.copy(goal.target);
  state.goalDist = goal.dist;
  if (snap) { state.camTarget.copy(goal.target); state.camDist = goal.dist; applyCamera(); }
}

function resize() {
  if (!state.inited || !state.host) return;
  const w = state.host.clientWidth, h = state.host.clientHeight;
  if (w > 0 && h > 0) {
    state.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    state.renderer.setSize(w, h, false);
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix();
    state.lastW = w; state.lastH = h;
  }
  refit(false);
  requestRender();
}
let renderQueued = false;
function requestRender() { renderQueued = true; }   // RAF 迴圈本來就每幀檢查，此旗標供貼圖載入後喚醒

function rebuild() {
  state.needsRebuild = false;
  const app = hasWindow ? window.WardrobeApp : null;
  const doll = (app && app.doll) || DEFAULT_DOLL;
  const items = (app && app.items) || [];
  const wornIds = (app && app.worn) || [];
  const byId = new Map(items.map(it => [it.id, it]));
  const wornItems = wornIds.map(id => byId.get(id)).filter(Boolean);
  const helpers = app ? { garmentBase: app.garmentBase, itemKind: app.itemKind } : null;
  const group = (state.modelStatus === 'loaded' && state.modelRoot)
    ? buildModelGroup(doll, wornItems, helpers, state.modelRoot)
    : buildDollGroup(doll, wornItems, helpers);
  if (state.dollGroup) {
    state.swayGroup.remove(state.dollGroup);
    disposeGroup(state.dollGroup);
  }
  state.dollGroup = group;
  state.swayGroup.add(group);
  refit(false);
}

/* ---- GLB 模型載入：進度提示覆蓋在舞台上；載入前先顯示程序化人偶，失敗保留並提示 ---- */
function setModelOverlay(text) {
  if (!hasDocument) return;
  if (!state.modelOverlay) {
    const el = document.createElement('div');
    el.id = 'modelLoadingOverlay';
    el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top, 0px) + 124px);left:50%;transform:translateX(-50%);z-index:90;' +
      'background:rgba(20,16,32,.78);color:#fff;font-size:14px;font-weight:700;letter-spacing:.04em;' +
      'padding:8px 16px;border-radius:999px;pointer-events:none;white-space:nowrap;' +
      'box-shadow:0 4px 18px rgba(0,0,0,.25);font-family:inherit;';
    state.modelOverlay = el;
  }
  if (text == null) { state.modelOverlay.remove(); return; }
  state.modelOverlay.textContent = text;
  if (document.body && state.modelOverlay.parentNode !== document.body) document.body.appendChild(state.modelOverlay);
}
function reportModelError(err, phase) {
  const status = (err && err.response && err.response.status) || (err && err.status) || 0;
  const msg = String((err && err.message) || err || '');
  let category = 'parse';
  if (status === 404 || /responded with 404|\b404\b/.test(msg)) category = 'notfound';
  else if (/failed to fetch|load failed|network|fetch/i.test(msg)) category = 'network';
  state.modelStatus = 'error';
  state.modelError = { category, status, message: msg, phase: phase || 'load' };
  setModelOverlay(null);
  if (hasWindow && typeof window.onDollModelError === 'function') {
    try { window.onDollModelError(category, state.modelError); } catch (e) { /* parent 回呼錯誤不影響 3D */ }
  } else {
    setModelOverlay('模型載入失敗，已使用內建 3D 人偶');
  }
  if (hasWindow && window.console) console.warn('[Doll3D] model ' + (phase || 'load') + ' failed', category, err);
}
function retryModel() {
  if (state.modelStatus === 'loading' || state.modelStatus === 'loaded') return;
  state.modelStatus = 'idle';
  state.modelError = null;
  loadModel();
}
function loadModel() {
  if (!hasWindow || state.modelStatus === 'loading' || state.modelStatus === 'loaded') return;
  state.modelStatus = 'loading';
  state.modelError = null;
  if (hasWindow && typeof window.onDollModelLoading === 'function') {
    try { window.onDollModelLoading(); } catch (e) { /* ignore */ }
  }
  setModelOverlay('模型載入中… 0%');
  try {
    new GLTFLoader().load('model.glb?v=3.3', gltf => {
      try {
        const inner = gltf.scene;
        const box = new THREE.Box3().setFromObject(inner);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const sc = 7.18 / Math.max(1e-6, size.y);      // 與程序化人偶同高，腳底 y=0、x/z 置中
        inner.scale.setScalar(sc);
        inner.position.set(-center.x * sc, -box.min.y * sc, -center.z * sc);
        let modelMesh = null;
        inner.traverse(obj => {
          obj.userData.keepModel = true;
          if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; modelMesh = obj; }
        });
        const root = new THREE.Group();
        root.userData.keepModel = true;
        root.add(inner);
        if (modelMesh) {   // V3.3 輕度 Laplacian 平滑（跳過頭部），去烘焙刻面/積木感
          try {
            const geo = modelMesh.geometry, pa = geo.attributes.position;
            if (geo.index && pa.count < 400000) {
              const idx = geo.index.array, n = pa.count;
              const adj = new Array(n);
              for (let i = 0; i < idx.length; i += 3) {
                const a = idx[i], b = idx[i + 1], c = idx[i + 2];
                (adj[a] || (adj[a] = [])).push(b, c);
                (adj[b] || (adj[b] = [])).push(a, c);
                (adj[c] || (adj[c] = [])).push(a, b);
              }
              const src = Float32Array.from(pa.array);
              for (let i = 0; i < n; i++) {
                const y = src[i * 3 + 1];
                if (y > 0.845 || !adj[i]) continue;      // 頭/髮/眼鏡不平滑，保留五官
                let sx = 0, sy = 0, sz = 0;
                const nb = adj[i];
                for (let k = 0; k < nb.length; k++) {
                  sx += src[nb[k] * 3]; sy += src[nb[k] * 3 + 1]; sz += src[nb[k] * 3 + 2];
                }
                const inv = 1 / nb.length, lam = 0.16;
                pa.array[i * 3]     = src[i * 3]     + (sx * inv - src[i * 3]) * lam;
                pa.array[i * 3 + 1] = src[i * 3 + 1] + (sy * inv - src[i * 3 + 1]) * lam;
                pa.array[i * 3 + 2] = src[i * 3 + 2] + (sz * inv - src[i * 3 + 2]) * lam;
              }
              pa.needsUpdate = true;
              geo.computeVertexNormals();
            }
          } catch (e) { if (window.console) console.warn('[Doll3D] smooth failed', e); }
        }
        if (modelMesh) {   // V3.2 客製化：保存原始頂點與原始貼圖供變形/換色
          root.userData.modelMesh = modelMesh;
          root.userData.origPos = Float32Array.from(modelMesh.geometry.attributes.position.array);
          const mat = modelMesh.material;
          if (mat && mat.map && mat.map.image) root.userData.baseImage = mat.map.image;
          if (mat) { mat.metalness = 0; mat.roughness = 0.65; }
        }
        state.modelRoot = root;
        state.modelStatus = 'loaded';
        state.modelError = null;
        setModelOverlay(null);
        if (hasWindow && typeof window.onDollModelLoaded === 'function') {
          try { window.onDollModelLoaded(); } catch (e) { /* ignore */ }
        }
        if (state.inited) { rebuild(); refit(false); requestRender(); }
      } catch (e) {
        reportModelError(e, 'setup');
      }
    }, ev => {
      if (ev && ev.total > 0) {
        setModelOverlay('模型載入中… ' + Math.min(100, Math.round(ev.loaded / ev.total * 100)) + '%');
      } else if (ev && ev.loaded > 0) {
        setModelOverlay('模型載入中… ' + (ev.loaded / 1048576).toFixed(1) + ' MB');
      }
    }, err => {
      reportModelError(err, 'load');
    });
  } catch (e) {
    reportModelError(e, 'load');
  }
}

function init() {
  if (state.inited) return true;
  if (!hasWindow || !hasDocument || !webglAvailable) return false;
  const host = hostForMode(state.mode) || hostForMode('dress') || hostForMode('custom');
  if (!host) return false;
  try {
    const renderer = new THREE.WebGLRenderer({
      alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;   // V3.3 柔和色調，去平板塑膠感
    renderer.toneMappingExposure = 1.04;
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement;
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;';
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 0.55, 0.1, 80);
    // 燈光：半球環境 + 主光（陰影）+ 補光 + 輪廓光
    scene.add(new THREE.HemisphereLight(0xfff6ec, 0xe8d5e0, 1.06));
    const key = new THREE.DirectionalLight(0xfff2e6, 1.30);
    key.position.set(4.5, 9.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4.5; key.shadow.camera.right = 4.5;
    key.shadow.camera.top = 9; key.shadow.camera.bottom = -1;
    key.shadow.camera.near = 2; key.shadow.camera.far = 26;
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.025; key.shadow.radius = 5;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffe9f2, 0.62);
    fill.position.set(-5, 4.5, 5);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xdfeaff, 0.70);
    rim.position.set(-2.5, 7.5, -6.5);
    scene.add(rim);
    // 地面陰影圓盤
    const floor = new THREE.Mesh(new THREE.CircleGeometry(2.7, 44),
      new THREE.ShadowMaterial({ opacity: 0.14 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.001;
    floor.receiveShadow = true;
    scene.add(floor);
    // rotGroup（使用者旋轉）> swayGroup（呼吸/搖晃）> dollGroup
    const rotGroup = new THREE.Group();
    const swayGroup = new THREE.Group();
    rotGroup.add(swayGroup);
    scene.add(rotGroup);

    Object.assign(state, { renderer, scene, camera, canvas, host, rotGroup, swayGroup, floor });
    state.inited = true;
    attachControls(canvas);
    resize();
    refit(true);
    rebuild();                       // 先把目前狀態建出來（含 init 前排隊的 update）
    loadModel();                     // 非同步載入 GLB，完成後自動換上模型
    state.pendingUpdate = false;
    state.lastTime = performance.now();
    requestAnimationFrame(frame);
    return true;
  } catch (e) {
    if (window.console) console.warn('[Doll3D] init failed', e);
    return false;
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!state.inited) return;
  const dt = Math.min(0.05, (now - state.lastTime) / 1000 || 0.016);
  state.lastTime = now;
  if (state.needsRebuild) rebuild();
  const host = state.host;
  const visible = host && host.clientWidth > 0 && host.clientHeight > 0 &&
    state.canvas.offsetParent !== null &&
    (!hasDocument || document.visibilityState === 'visible');
  if (!visible) return;              // 隱藏時暫停渲染（重建已在上面完成）
  if (host.clientWidth !== state.lastW || host.clientHeight !== state.lastH) resize();
  // 旋轉慣性 + 自動旋轉
  if (!state.dragging) {
    if (Math.abs(state.velY) > 0.0004) { state.rotY += state.velY; state.velY *= 0.94; }
    if (state.autoRotate) state.rotY += dt * 0.55;
  }
  state.rotGroup.rotation.y = state.rotY;
  // 呼吸微動（內層，不干擾使用者旋轉）：V3.2.3 模型版只做極輕微呼吸，不做假動作
  if (state.modelStatus === 'loaded') {
    const t = now / 1000;
    state.swayGroup.rotation.z = Math.sin(t * 0.7) * 0.0025;
    state.swayGroup.position.y = Math.sin(t * 1.4) * 0.006;
    state.swayGroup.scale.y = 1 + Math.sin(t * 1.4) * 0.0012;
  } else {
    const t = now / 1000;
    state.swayGroup.rotation.z = Math.sin(t * 0.8) * 0.006;
    state.swayGroup.position.y = Math.sin(t * 1.55) * 0.009;
    state.swayGroup.scale.y = 1 + Math.sin(t * 1.55) * 0.0022;
  }
  // 相機平滑趨近目標取景
  const k = 1 - Math.pow(0.0018, dt);            // 約 0.35 秒到位
  state.camTarget.lerp(state.goalTarget, k);
  state.camDist = lerp(state.camDist, state.goalDist, k);
  applyCamera();
  state.renderer.render(state.scene, state.camera);
  renderQueued = false;
}

/* ---------------- 觸控/滑鼠控制（只綁 canvas，不擋 UI 按鈕） ---------------- */
function attachControls(canvas) {
  const pointers = new Map();
  let lastX = 0, lastY = 0, lastT = 0, pinchDist = 0, lastTapT = 0, lastTapX = 0, lastTapY = 0;
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    state.dragging = true; state.velY = 0;
    lastX = e.clientX; lastY = e.clientY; lastT = performance.now();
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
    if (pointers.size === 1) {        // 雙擊/雙點重置
      const now = performance.now();
      if (now - lastTapT < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 44) {
        resetView(); lastTapT = 0;
      } else { lastTapT = now; lastTapX = e.clientX; lastTapY = e.clientY; }
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {        // 雙指縮放
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0 && d > 0) {
        state.zoom = clamp(state.zoom * (pinchDist / d), 0.45, 1.9);
        refit(false);
      }
      pinchDist = d;
      return;
    }
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    const now = performance.now(), dt = Math.max(1, now - lastT);
    state.rotY += dx * 0.011;
    state.velY = clamp(dx * 0.011 * (16.7 / dt), -0.22, 0.22);
    state.pitch = clamp(state.pitch + dy * 0.0028, -0.14, 0.50);
    lastX = e.clientX; lastY = e.clientY; lastT = now;
  });
  const release = e => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) state.dragging = false;
    pinchDist = 0;
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    state.zoom = clamp(state.zoom * Math.exp(e.deltaY * 0.0011), 0.45, 1.9);
    refit(false);
  }, { passive: false });
  canvas.addEventListener('dblclick', e => { e.preventDefault(); resetView(); });
}

function update() {
  if (!state.inited) { state.pendingUpdate = true; return; }
  state.needsRebuild = true;          // RAF 合併：滑桿拖曳連續呼叫只重建一次/幀
}
function setMode(mode) {
  state.mode = mode === 'custom' ? 'custom' : 'dress';
  if (!state.inited) return;
  const host = hostForMode(state.mode);
  if (host && host !== state.host) {
    host.appendChild(state.canvas);   // 搬移 canvas（renderer 狀態保留）
    state.host = host;
    state.lastW = state.lastH = 0;
  }
  resize();
  refit(false);
}
function setClose(close) {
  state.close = !!close;
  if (state.inited) refit(false);
}
function setAutoRotate(on) { state.autoRotate = !!on; }
function resetView() {
  state.rotY = 0; state.velY = 0; state.pitch = 0.045; state.zoom = 1;
  if (state.inited) refit(false);
}
/* 離屏快照：暫時改尺寸/取景渲染，之後完整還原，不干擾目前模式與角度 */
function snapshot(opts) {
  if (!state.inited) return null;
  const o = opts || {};
  const w = Math.max(16, o.width || 300), h = Math.max(16, o.height || 600);
  if (state.needsRebuild) rebuild();
  const r = state.renderer;
  const prevSize = new THREE.Vector2();
  r.getSize(prevSize);
  const prevPR = r.getPixelRatio();
  const prevAspect = state.camera.aspect;
  const prevTarget = state.camTarget.clone(), prevDist = state.camDist;
  const prevSway = { rz: state.swayGroup.rotation.z, y: state.swayGroup.position.y, sy: state.swayGroup.scale.y };
  try {
    const close = o.close !== undefined ? !!o.close
      : (state.mode === 'custom' && state.close);
    const doll = (window.WardrobeApp && window.WardrobeApp.doll) || DEFAULT_DOLL;
    const shift = (clamp(doll.leg || 100, 60, 150) - 100) * (state.modelStatus === 'loaded' ? 0.037 : 0.012);
    state.camTarget.copy(close ? V3(0, state.modelStatus === 'loaded' ? 6.58 + shift : 6.12 + shift, 0) : V3(0, 3.62 + shift * 0.5, 0));
    state.camDist = fitDistance(w / h, close, shift);       // 快照用標準取景（不含使用者縮放）
    state.rotGroup.rotation.y = state.rotY;           // 保留目前旋轉角度
    state.swayGroup.rotation.z = 0;                   // 靜止姿勢，縮圖乾淨
    state.swayGroup.position.y = 0; state.swayGroup.scale.y = 1;
    if (o.transparent) state.floor.visible = false;
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix();
    applyCamera();
    r.render(state.scene, state.camera);
    return state.canvas.toDataURL('image/png');
  } catch (e) {
    if (window.console) console.warn('[Doll3D] snapshot failed', e);
    return null;
  } finally {
    state.floor.visible = true;
    state.swayGroup.rotation.z = prevSway.rz;
    state.swayGroup.position.y = prevSway.y;
    state.swayGroup.scale.y = prevSway.sy;
    state.camTarget.copy(prevTarget);
    state.camDist = prevDist;
    r.setPixelRatio(prevPR);
    if (state.host && state.host.clientWidth > 0) {
      r.setSize(state.host.clientWidth, state.host.clientHeight, false);
      state.lastW = state.host.clientWidth; state.lastH = state.host.clientHeight;
    } else {
      r.setSize(prevSize.x, prevSize.y, false);
    }
    state.camera.aspect = prevAspect;
    state.camera.updateProjectionMatrix();
    applyCamera();
    requestRender();
  }
}
function debugInfo() {
  let meshes = 0, triangles = 0;
  if (state.dollGroup) {
    state.dollGroup.traverse(obj => {
      if (obj.isMesh) {
        meshes++;
        const geo = obj.geometry;
        triangles += geo.index ? geo.index.count / 3
          : (geo.attributes.position ? geo.attributes.position.count / 3 : 0);
      }
    });
  }
  return { meshes, triangles: Math.round(triangles), rotY: state.rotY,
    mode: state.mode, close: state.close, inited: state.inited,
    modelStatus: state.modelStatus, modelLoaded: state.modelStatus === 'loaded' };
}

function setView(v) {   // 程式化設定視角（預覽/測試用）
  if (!v) return;
  if (v.rotY !== undefined) state.rotY = v.rotY;
  if (v.pitch !== undefined) state.pitch = clamp(v.pitch, -0.14, 0.50);
  if (v.zoom !== undefined) state.zoom = clamp(v.zoom, 0.45, 1.9);
  state.velY = 0;
  if (state.inited) refit(false);
}
const Doll3D = {
  available: webglAvailable,
  init, update, setMode, setClose, setAutoRotate, resetView, resize, snapshot, debugInfo, setView, retryModel,
  get modelLoaded() { return state.modelStatus === 'loaded'; },
  get modelStatus() { return state.modelStatus; },
  get modelError() { return state.modelError || null; },
};
export { Doll3D };

/* 自動 init：模組載入後掛上 window.Doll3D，init 完成通知 parent 切換 body.gl3d */
if (hasWindow && hasDocument) {
  window.Doll3D = Doll3D;
  const boot = () => {
    const ok = init();
    if (ok && !window.WardrobeApp) {
      // 模組比 parent 主程式先載入時，等 WardrobeApp 出現再依真實狀態重建一次
      let tries = 0;
      const wait = setInterval(() => {
        if (window.WardrobeApp || ++tries > 30) { clearInterval(wait); if (window.WardrobeApp) update(); }
      }, 100);
    }
    if (typeof window.onDoll3DReady === 'function') {
      try { window.onDoll3DReady(ok); } catch (e) { /* parent 回呼錯誤不影響 3D */ }
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
